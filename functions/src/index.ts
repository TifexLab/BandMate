// BandMate server. Three functions, all of them need the secrets set with `firebase functions:secrets:set` (never in code):
//   createConnectLink    (callable, band admin)  -> Stripe Express onboarding link for the band's payout account
//   createTicketCheckout (callable, public)      -> Stripe Checkout for N tickets (money to the band, BandMate keeps its fee)
//   stripeWebhook        (HTTPS, Stripe)         -> after a verified payment: paid codes, sale, PDF + e-mail; keeps the band's Connect status up to date
// NOT yet run against Stripe (no keys were available when this was written): test in Stripe TEST mode first.
import { onCall, onRequest, HttpsError } from "firebase-functions/v2/https";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { defineSecret, defineString } from "firebase-functions/params";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import Stripe from "stripe";
import { createPaidCodes } from "./codes";
import { serviceFeeCents } from "./fees";
import { ECB_URL, parseEcbRates } from "./rates";
import { createDoorPass, doorInfo, doorScan, DoorError, openDoorByPin } from "./door";
import { applyAccountUpdate, applyPaymentsAction, PaymentsError, termsConsent, type PaymentsAction } from "./paymentsAdmin";
import { createMerchOrder, picksTotal, type PendingLine } from "./merch";
import { buildTicketsPdf } from "./ticketPdf";
import { sendMail, ticketMail, merchMail } from "./email";

initializeApp();
const db = getFirestore();
const REGION = "europe-west1";
const STRIPE_SECRET_KEY = defineSecret("STRIPE_SECRET_KEY");
const STRIPE_WEBHOOK_SECRET = defineSecret("STRIPE_WEBHOOK_SECRET");
const RESEND_API_KEY = defineSecret("RESEND_API_KEY");
const PLATFORM_HOST = defineString("PLATFORM_HOST", { default: "bandmate.shop" });
const MAIL_FROM = defineString("MAIL_FROM", { default: "BandMate <tickets@bandmate.shop>" });

const COUNTRIES = ["SK", "CZ", "AT", "DE", "PL", "HU"];
const siteBase = (bandId: string) => `https://${PLATFORM_HOST.value()}/b/${bandId}`;
const dmy = (s: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return m ? `${Number(m[3])}.${Number(m[2])}.${m[1]}` : s; };
const todayBratislava = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Bratislava" });
const stripeClient = () => new Stripe(STRIPE_SECRET_KEY.value());
/** Stripe's own error text (e.g. "Connect is not enabled") is useful to the admin and safe to show; anything else stays "internal". */
const stripeFail = (e: unknown): never => {
  console.error("Stripe call failed", e);
  if (e instanceof HttpsError) throw e;
  const msg = e && typeof e === "object" && "message" in e && (e as { type?: string }).type?.startsWith("Stripe") ? String((e as { message: string }).message) : "";
  throw new HttpsError(msg ? "failed-precondition" : "internal", msg ? `Stripe: ${msg}` : "internal");
};
const asLang = (v: unknown): "sk" | "en" => (v === "en" ? "en" : "sk");

/** A band admin starts (or continues) Stripe's own onboarding form for the band's payout account (IBAN + identity check happen in Stripe's form). */
export const createConnectLink = onCall({ region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (req) => {
  if (!req.auth?.token.email_verified) throw new HttpsError("unauthenticated", "Sign in with a verified e-mail.");
  const bandId = String(req.data?.bandId || "");
  if (!/^[a-z0-9-]{3,40}$/.test(bandId)) throw new HttpsError("invalid-argument", "bandId");
  const member = await db.doc(`bands/${bandId}/members/${req.auth.uid}`).get();
  if (!member.exists || member.data()?.role !== "admin") throw new HttpsError("permission-denied", "Only a band admin can switch on card payments.");
  const band = await db.doc(`bands/${bandId}`).get();
  if (!band.exists || band.data()?.status !== "active") throw new HttpsError("failed-precondition", "Band is not active.");
  const country = COUNTRIES.includes(String(req.data?.country)) ? String(req.data.country) : "SK";
  const stripe = stripeClient();
  const payRef = db.doc(`bands/${bandId}/settings/payments`);
  const existing = (await payRef.get()).data() as { stripeAccountId?: string; termsVersion?: string } | undefined;
  // The band must have accepted the online-payment terms (BandMate is only the platform; the band is the seller and handles complaints and refunds) before onboarding starts.
  let consent: Record<string, unknown> = {};
  try { consent = termsConsent(existing, req.data?.acceptTerms === true, { uid: req.auth.uid, email: req.auth.token.email }); } catch (e) { if (e instanceof PaymentsError) throw new HttpsError("failed-precondition", e.message); throw e; }
  if (Object.keys(consent).length) await payRef.set(consent, { merge: true });
  let accountId = existing?.stripeAccountId;
  if (!accountId) {
    const acct = await stripe.accounts.create({ type: "express", country, email: req.auth.token.email, capabilities: { card_payments: { requested: true }, transfers: { requested: true } }, metadata: { bandId } }).catch(stripeFail);
    accountId = acct.id;
    await payRef.set({ stripeAccountId: accountId, chargesEnabled: false, payoutsEnabled: false, detailsSubmitted: false, updatedAt: Date.now() }, { merge: true });
  }
  const back = `${siteBase(bandId)}/band/settings`;
  const link = await stripe.accountLinks.create({ account: accountId, refresh_url: back, return_url: back, type: "account_onboarding" }).catch(stripeFail);
  return { url: link.url };
});

/** The band's admin opens the Stripe Express Dashboard (balance, payments, payouts, bank account) through a one-time login link. Needs a finished onboarding. */
export const createStripeDashboardLink = onCall({ region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (req) => {
  if (!req.auth?.token.email_verified) throw new HttpsError("unauthenticated", "Sign in with a verified e-mail.");
  const bandId = String(req.data?.bandId || "");
  if (!/^[a-z0-9-]{3,40}$/.test(bandId)) throw new HttpsError("invalid-argument", "bad request");
  const member = await db.doc(`bands/${bandId}/members/${req.auth.uid}`).get();
  if (!member.exists || member.data()?.role !== "admin") throw new HttpsError("permission-denied", "Only a band admin can open the Stripe overview.");
  const pay = (await db.doc(`bands/${bandId}/settings/payments`).get()).data() as { stripeAccountId?: string; detailsSubmitted?: boolean } | undefined;
  if (!pay?.stripeAccountId) throw new HttpsError("failed-precondition", "Online payments are not set up for this band.");
  if (!pay.detailsSubmitted) throw new HttpsError("failed-precondition", "Finish the Stripe verification first, then the overview opens.");
  const link = await stripeClient().accounts.createLoginLink(pay.stripeAccountId).catch(stripeFail);
  return { url: link.url };
});

/** The band's admin pauses, resumes or disconnects online payments. Pause keeps the Stripe account (resume is instant); disconnect removes it at Stripe (refused while money is still to be paid out). */
export const setCardPayments = onCall({ region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (req) => {
  if (!req.auth?.token.email_verified) throw new HttpsError("unauthenticated", "Sign in with a verified e-mail.");
  const bandId = String(req.data?.bandId || "");
  const action = String(req.data?.action || "") as PaymentsAction;
  if (!/^[a-z0-9-]{3,40}$/.test(bandId) || !["pause", "resume", "disconnect"].includes(action)) throw new HttpsError("invalid-argument", "bad request");
  const member = await db.doc(`bands/${bandId}/members/${req.auth.uid}`).get();
  if (!member.exists || member.data()?.role !== "admin") throw new HttpsError("permission-denied", "Only a band admin can change online payments.");
  try {
    await applyPaymentsAction(db, stripeClient(), bandId, action);
  } catch (e) {
    if (e instanceof PaymentsError) throw new HttpsError("failed-precondition", e.message);
    return stripeFail(e);
  }
  return { ok: true };
});

const doorFail = (e: unknown): never => {
  if (e instanceof DoorError) throw new HttpsError(e.kind === "locked" ? "resource-exhausted" : e.kind === "gone" ? "failed-precondition" : "not-found", e.message);
  throw e;
};
const activeBand = async (bandId: string) => {
  if (!/^[a-z0-9-]{3,40}$/.test(bandId)) throw new HttpsError("invalid-argument", "bad request");
  const b = await db.doc(`bands/${bandId}`).get();
  if (!b.exists || b.data()?.status !== "active") throw new HttpsError("not-found", "Band not found.");
};

/** Band staff creates / cancels / deletes a door pass (a check-in link + PIN for ONE concert, for a person with no account). */
export const manageDoorPass = onCall({ region: REGION }, async (req) => {
  if (!req.auth?.token.email_verified) throw new HttpsError("unauthenticated", "Sign in with a verified e-mail.");
  const bandId = String(req.data?.bandId || "");
  await activeBand(bandId);
  const member = await db.doc(`bands/${bandId}/members/${req.auth.uid}`).get();
  if (!member.exists || !["admin", "bandmate"].includes(member.data()?.role)) throw new HttpsError("permission-denied", "Only band staff can manage door passes.");
  const action = String(req.data?.action || "");
  if (action === "create") {
    const ticketId = String(req.data?.ticketId || "");
    const tk = await db.doc(`bands/${bandId}/tickets/${ticketId}`).get();
    if (!/^[A-Za-z0-9]{10,40}$/.test(ticketId) || !tk.exists) throw new HttpsError("not-found", "Concert not found.");
    const endDate = String(tk.data()?.endDate || tk.data()?.startDate || "");
    const end = Date.parse(`${endDate}T00:00:00Z`);
    const expiresAt = (Number.isFinite(end) ? end : Date.now()) + 48 * 3600 * 1000; // the whole last day of the concert plus a safety margin
    try { return await createDoorPass(db, { bandId, ticketId, label: String(req.data?.label || ""), expiresAt }); } catch (e) { return doorFail(e); }
  }
  const passId = String(req.data?.passId || "");
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(passId)) throw new HttpsError("invalid-argument", "bad request");
  const ref = db.doc(`bands/${bandId}/doorPasses/${passId}`);
  if (action === "revoke") await ref.set({ revoked: true }, { merge: true });
  else if (action === "delete") await ref.delete();
  else throw new HttpsError("invalid-argument", "bad request");
  return { ok: true };
});

/** The person at the entrance opens their pass with the link token or the 6-digit PIN (no login). Returns the token to scan with, plus the concert's name. */
export const doorOpen = onCall({ region: REGION }, async (req) => {
  const bandId = String(req.data?.bandId || "");
  await activeBand(bandId);
  try {
    const info = req.data?.pin ? await openDoorByPin(db, bandId, String(req.data.pin).trim()) : { token: String(req.data?.token || ""), ...(await doorInfo(db, bandId, String(req.data?.token || ""))) };
    const tk = await db.doc(`bands/${bandId}/tickets/${info.ticketId}`).get();
    return { token: info.token, label: info.label, ticketName: (tk.data()?.name as string) || "" };
  } catch (e) { return doorFail(e); }
});

/** One scan at the entrance: checks the code against the pass's concert and marks a paid, unused code used (see functions/src/door.ts). */
export const doorScanCall = onCall({ region: REGION }, async (req) => {
  const bandId = String(req.data?.bandId || "");
  await activeBand(bandId);
  try {
    return await doorScan(db, { bandId, token: String(req.data?.token || ""), text: String(req.data?.text || "").slice(0, 300), today: todayBratislava() });
  } catch (e) { return doorFail(e); }
});

/** A fan buys N tickets by card. The payment goes to the band's Stripe account; BandMate's fee is taken from it (application fee). */
export const createTicketCheckout = onCall({ region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (req) => {
  const bandId = String(req.data?.bandId || ""), ticketId = String(req.data?.ticketId || "");
  const qty = Math.floor(Number(req.data?.qty));
  if (!/^[a-z0-9-]{3,40}$/.test(bandId) || !/^[A-Za-z0-9]{10,40}$/.test(ticketId) || !(qty >= 1 && qty <= 20)) throw new HttpsError("invalid-argument", "bad request");
  const [band, ticketSnap, pub, pay] = await Promise.all([db.doc(`bands/${bandId}`).get(), db.doc(`bands/${bandId}/tickets/${ticketId}`).get(), db.doc(`bands/${bandId}/settings/public`).get(), db.doc(`bands/${bandId}/settings/payments`).get()]);
  if (!band.exists || band.data()?.status !== "active" || !ticketSnap.exists) throw new HttpsError("not-found", "Ticket not found.");
  const t = ticketSnap.data() as { name: string; price: number; visible: boolean; endDate: string; max: number | null; paidCount?: number };
  if (!t.visible) throw new HttpsError("not-found", "Ticket not found.");
  if (t.endDate < todayBratislava()) throw new HttpsError("failed-precondition", "The event is over.");
  if (t.max != null && (t.paidCount || 0) + qty > t.max) throw new HttpsError("failed-precondition", "Not enough tickets left.");
  const acct = pay.data() as { stripeAccountId?: string; chargesEnabled?: boolean; payoutsEnabled?: boolean; paused?: boolean } | undefined;
  if (!acct?.stripeAccountId || !acct.chargesEnabled || !acct.payoutsEnabled) throw new HttpsError("failed-precondition", "This band has not switched on card payments.");
  if (acct.paused) throw new HttpsError("failed-precondition", "The band has paused online payments.");
  if ((pub.data()?.currency ?? "€") !== "€") throw new HttpsError("failed-precondition", "Only EUR is supported for now.");
  const unit = Math.round(t.price * 100);
  if (unit < 50) throw new HttpsError("failed-precondition", "Price too low for a card payment.");
  const total = unit * qty, fee = serviceFeeCents(total), lang = asLang(req.data?.lang);
  const ret = `${siteBase(bandId)}/listok/${ticketId}`;
  const metadata = { bandId, ticketId, qty: String(qty), lang };
  const session = await stripeClient().checkout.sessions.create({
    mode: "payment",
    locale: lang,
    line_items: [
      { quantity: qty, price_data: { currency: "eur", unit_amount: unit, product_data: { name: t.name } } },
      { quantity: 1, price_data: { currency: "eur", unit_amount: fee, product_data: { name: lang === "sk" ? "Servisný poplatok" : "Service fee" } } },
    ],
    payment_intent_data: { application_fee_amount: fee, transfer_data: { destination: acct.stripeAccountId }, metadata },
    metadata,
    success_url: `${ret}?paid=1`,
    cancel_url: ret,
    // New Stripe accounts have "Managed Payments" (Stripe as merchant of record) on by default, which cannot be combined with Connect fees.
    managed_payments: { enabled: false },
  } as Stripe.Checkout.SessionCreateParams).catch(stripeFail);
  return { url: session.url };
});

/** A fan buys merch by card: a cart of up to 10 lines (product or bundle, N pieces each; for a bundle also the chosen sizes). Labels, prices and sizes are re-read from the database; only ids, quantities and sizes come from the browser. One service fee per order. */
export const createMerchCheckout = onCall({ region: REGION, secrets: [STRIPE_SECRET_KEY] }, async (req) => {
  const bandId = String(req.data?.bandId || "");
  if (!/^[a-z0-9-]{3,40}$/.test(bandId)) throw new HttpsError("invalid-argument", "bad request");
  type RawLine = { kind?: unknown; refId?: unknown; qty?: unknown; picks?: unknown };
  const raw: RawLine[] = Array.isArray(req.data?.lines) ? (req.data.lines as RawLine[]).slice(0, 11) : [{ kind: req.data?.kind, refId: req.data?.refId, qty: req.data?.qty, picks: req.data?.picks }];
  if (!raw.length || raw.length > 10) throw new HttpsError("invalid-argument", "bad request");
  const bandRef = db.doc(`bands/${bandId}`);
  const [band, pub, pay] = await Promise.all([bandRef.get(), bandRef.collection("settings").doc("public").get(), bandRef.collection("settings").doc("payments").get()]);
  if (!band.exists || band.data()?.status !== "active") throw new HttpsError("not-found", "Band not found.");
  const acct = pay.data() as { stripeAccountId?: string; chargesEnabled?: boolean; payoutsEnabled?: boolean; paused?: boolean } | undefined;
  if (!acct?.stripeAccountId || !acct.chargesEnabled || !acct.payoutsEnabled) throw new HttpsError("failed-precondition", "This band has not switched on card payments.");
  if (acct.paused) throw new HttpsError("failed-precondition", "The band has paused online payments.");
  if ((pub.data()?.currency ?? "€") !== "€") throw new HttpsError("failed-precondition", "Only EUR is supported for now.");

  const key = (n: string) => String(n || "").trim().toLowerCase();
  const itemName = (it: { name: string; variant?: string }) => (it.variant ? `${it.name} ${it.variant}` : it.name);
  const lines: PendingLine[] = [];
  for (const r of raw) {
    const kind = r.kind === "bundle" ? "bundle" : "item";
    const refId = String(r.refId || "");
    const qty = Math.floor(Number(r.qty));
    if (!/^[A-Za-z0-9]{10,40}$/.test(refId) || !(qty >= 1 && qty <= 10)) throw new HttpsError("invalid-argument", "bad request");
    if (kind === "item") {
      const it = (await bandRef.collection("items").doc(refId).get()).data() as { name: string; variant?: string; price: number; visible: boolean; cardPay?: boolean; soldOut?: boolean } | undefined;
      if (!it || !it.visible || !it.cardPay) throw new HttpsError("not-found", "Product not found.");
      if (it.soldOut) throw new HttpsError("failed-precondition", "Not enough in stock.");
      lines.push({ kind, refId, label: itemName(it), price: it.price, qty, picks: [{ itemId: refId, qty }] });
    } else {
      const b = (await bandRef.collection("bundles").doc(refId).get()).data() as { name: string; price: number; visible: boolean; cardPay?: boolean; parts: { name: string; qty: number }[] } | undefined;
      if (!b || !b.visible || !b.cardPay || !b.parts?.length) throw new HttpsError("not-found", "Bundle not found.");
      // The chosen pieces: every part needs exactly part.qty * qty pieces of items with that name (any size).
      const chosen: Record<string, number> = {};
      for (const p of (Array.isArray(r.picks) ? (r.picks as { itemId?: unknown; qty?: unknown }[]).slice(0, 60) : [])) {
        const id = String(p.itemId || ""), n = Math.floor(Number(p.qty));
        if (!/^[A-Za-z0-9]{10,40}$/.test(id) || !(n >= 1 && n <= 100)) throw new HttpsError("invalid-argument", "bad picks");
        chosen[id] = (chosen[id] || 0) + n;
      }
      const ids = Object.keys(chosen);
      const snaps = await Promise.all(ids.map((id) => bandRef.collection("items").doc(id).get()));
      const byId = new Map(snaps.map((x) => [x.id, x.data() as { name: string; variant?: string; visible: boolean; soldOut?: boolean } | undefined]));
      const perName: Record<string, number> = {};
      for (const id of ids) {
        const it = byId.get(id);
        if (!it || !it.visible || it.soldOut) throw new HttpsError("invalid-argument", "bad picks");
        perName[key(it.name)] = (perName[key(it.name)] || 0) + chosen[id];
      }
      const wanted: Record<string, number> = {};
      for (const part of b.parts) wanted[key(part.name)] = (wanted[key(part.name)] || 0) + (part.qty || 1) * qty;
      for (const n of new Set([...Object.keys(wanted), ...Object.keys(perName)])) if ((wanted[n] || 0) !== (perName[n] || 0)) throw new HttpsError("invalid-argument", "The chosen sizes do not match the bundle.");
      const detail = ids.map((id) => `${chosen[id] > 1 ? chosen[id] + "× " : ""}${itemName(byId.get(id)!)}`).join(", ");
      lines.push({ kind, refId, label: b.name, detail, price: b.price, qty, picks: ids.map((id) => ({ itemId: id, qty: chosen[id] })) });
    }
  }
  // Enough in stock for the whole cart together (the same piece can be in two lines).
  for (const [id, n] of Object.entries(picksTotal(lines))) {
    if (Number((await bandRef.collection("stock").doc(id).get()).data()?.qty ?? 0) < n) throw new HttpsError("failed-precondition", "Not enough in stock.");
  }

  const units = lines.map((l) => Math.round(l.price * 100));
  const total = lines.reduce((t, l, i) => t + units[i] * l.qty, 0);
  if (units.some((u) => u < 1) || total < 50) throw new HttpsError("failed-precondition", "Price too low for a card payment.");
  const fee = serviceFeeCents(total), lang = asLang(req.data?.lang);
  const pendingRef = bandRef.collection("merchPending").doc();
  await pendingRef.set({ lines, createdAt: Date.now() });
  const ret = siteBase(bandId);
  const metadata = { bandId, kind: "merch", pendingId: pendingRef.id, lang };
  const session = await stripeClient().checkout.sessions.create({
    mode: "payment",
    locale: lang,
    line_items: [
      ...lines.map((l, i) => ({ quantity: l.qty, price_data: { currency: "eur", unit_amount: units[i], product_data: { name: l.detail ? `${l.label} (${l.detail})` : l.label } } })),
      { quantity: 1, price_data: { currency: "eur", unit_amount: fee, product_data: { name: lang === "sk" ? "Servisný poplatok" : "Service fee" } } },
    ],
    payment_intent_data: { application_fee_amount: fee, transfer_data: { destination: acct.stripeAccountId }, metadata },
    metadata,
    success_url: `${ret}?paid=1`,
    cancel_url: ret,
    managed_payments: { enabled: false },
  } as Stripe.Checkout.SessionCreateParams).catch(stripeFail);
  return { url: session.url };
});

/** Stripe tells us about payments and about the band's payout-account status. The signature is verified, nothing else is trusted. */
export const stripeWebhook = onRequest({ region: REGION, secrets: [STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET, RESEND_API_KEY] }, async (req, res) => {
  // The secret may hold several signing secrets separated by commas (one per Stripe endpoint: "Your account" and "Connected accounts").
  let event: Stripe.Event | null = null;
  for (const secret of STRIPE_WEBHOOK_SECRET.value().split(",").map((x) => x.trim()).filter(Boolean)) {
    try {
      event = stripeClient().webhooks.constructEvent(req.rawBody, String(req.headers["stripe-signature"] || ""), secret);
      break;
    } catch { /* try the next secret */ }
  }
  if (!event) {
    res.status(400).send("bad signature");
    return;
  }
  try {
    if (event.type === "account.updated") {
      await applyAccountUpdate(db, event.data.object as Stripe.Account);
    } else if (event.type === "checkout.session.completed") {
      const s = event.data.object as Stripe.Checkout.Session;
      const { bandId, ticketId, qty, lang, kind, pendingId } = s.metadata || {};
      const email = s.customer_details?.email;
      if (s.payment_status === "paid" && kind === "merch" && bandId && pendingId && email) {
        const pend = await db.doc(`bands/${bandId}/merchPending/${pendingId}`).get();
        const orderRef = db.doc(`bands/${bandId}/ticketOrders/${s.id}`);
        const existing = await orderRef.get();
        if (!pend.exists && !existing.exists) throw new Error(`pending merch order ${pendingId} not found`);
        const lines = (pend.data()?.lines ?? []) as PendingLine[];
        const order = await createMerchOrder(db, { bandId, orderId: s.id, email, lines });
        if (!(await orderRef.get()).data()?.emailedAt) {
          const pub = await db.doc(`bands/${bandId}/settings/public`).get();
          const bandName = (pub.data()?.bandName as string) || bandId;
          const total = (s.amount_total ?? 0) / 100;
          const L = asLang(lang);
          const totalText = `${(total % 1 ? total.toFixed(2) : String(total)).replace(".", L === "sk" ? "," : ".")} €`;
          const mail = merchMail(L, { bandName, lines: order.lines, totalText });
          await sendMail(fetch as never, RESEND_API_KEY.value(), { from: MAIL_FROM.value(), to: email, ...mail });
          await orderRef.set({ emailedAt: Date.now() }, { merge: true });
          await db.doc(`bands/${bandId}/merchPending/${pendingId}`).delete().catch(() => {});
        }
      } else if (s.payment_status === "paid" && bandId && ticketId && email) {
        const base = siteBase(bandId);
        const order = await createPaidCodes(db, { bandId, ticketId, qty: Math.min(20, Math.max(1, Number(qty) || 1)), orderId: s.id, email, base });
        const orderRef = db.doc(`bands/${bandId}/ticketOrders/${s.id}`);
        if (!(await orderRef.get()).data()?.emailedAt) {
          const [tk, pub] = await Promise.all([db.doc(`bands/${bandId}/tickets/${ticketId}`).get(), db.doc(`bands/${bandId}/settings/public`).get()]);
          const t = tk.data() as { startDate: string; endDate: string; time?: string; place?: string };
          const L = asLang(lang);
          const dateText = t.endDate && t.endDate !== t.startDate ? `${dmy(t.startDate)} – ${dmy(t.endDate)}` : dmy(t.startDate);
          const bandName = (pub.data()?.bandName as string) || bandId;
          const pdf = await buildTicketsPdf({ bandName, ticketName: order.ticketName, dateText, place: t.place || "", time: t.time || "", lang: L }, order.codes);
          const mail = ticketMail(L, { bandName, ticketName: order.ticketName, dateText, qty: order.codes.length });
          await sendMail(fetch as never, RESEND_API_KEY.value(), { from: MAIL_FROM.value(), to: email, ...mail, attachments: [{ filename: `${order.ticketName.replace(/[^\w.-]+/g, "_")}.pdf`, content: Buffer.from(pdf).toString("base64") }] });
          await orderRef.set({ emailedAt: Date.now() }, { merge: true });
        }
      }
    }
    res.status(200).send("ok");
  } catch (e) {
    console.error("webhook failed", event.type, e);
    res.status(500).send("error"); // Stripe retries; createPaidCodes and emailedAt make a retry safe
  }
});

/** Every 6 hours: store the ECB's latest EUR reference rates in the public doc `rates/latest` (the ECB publishes once per working day). On any failure the last good rates stay. */
export const updateRates = onSchedule({ region: REGION, schedule: "every 6 hours", timeZone: "Europe/Bratislava" }, async () => {
  const res = await fetch(ECB_URL);
  if (!res.ok) throw new Error(`ECB answered ${res.status}`);
  const parsed = parseEcbRates(await res.text());
  if (!parsed) throw new Error("ECB answer was not understood");
  await db.doc("rates/latest").set({ ...parsed, updatedAt: Date.now() });
});
