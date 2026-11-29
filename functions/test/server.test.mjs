import { test, before } from "node:test";
import assert from "node:assert/strict";
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { PDFDocument } from "pdf-lib";
import { createPaidCodes, checkUrl } from "../lib/codes.js";
import { createMerchOrder } from "../lib/merch.js";
import { parseEcbRates } from "../lib/rates.js";
import { createDoorPass, openDoorByPin, doorInfo, doorScan, DoorError } from "../lib/door.js";
import { applyPaymentsAction, applyAccountUpdate, PaymentsError, termsConsent, PAYMENT_TERMS_VERSION as serverTerms } from "../lib/paymentsAdmin.js";
import { PAYMENT_TERMS_VERSION as clientTerms } from "../../src/lib/paymentTerms.ts";
import { buildTicketsPdf } from "../lib/ticketPdf.js";
import { sendMail, ticketMail, merchMail } from "../lib/email.js";
import { totalChargeCents as serverFee, serviceFeeCents as serverSvc } from "../lib/fees.js";
import { totalChargeCents as clientFee, serviceFeeCents as clientSvc } from "../../src/lib/fees.ts";

let db;
before(() => { initializeApp({ projectId: "demo-bandmate" }); db = getFirestore(); });

test("the server and the app calculate the BandMate fee identically", () => {
  for (const c of [0, 1, 20, 49, 50, 99, 100, 333, 1000, 1234, 2500, 9999, 100000]) { assert.equal(serverFee(c), clientFee(c), `amount ${c}`); assert.equal(serverSvc(c), clientSvc(c), `fee ${c}`); }
});

test("a paid order creates one paid code per ticket, records the sale and counts the tickets, once", async () => {
  await db.doc("bands/b1").set({ name: "B", status: "active" });
  await db.doc("bands/b1/tickets/t1").set({ name: "Letný koncert", prefix: "Band-may5", price: 10, paidCount: 2, visible: true });
  const o = { bandId: "b1", ticketId: "t1", qty: 3, orderId: "cs_test_1", email: "fan@example.com", base: "https://bandmate.shop/b/b1", now: 1000 };
  const r = await createPaidCodes(db, o);
  assert.equal(r.created, true);
  assert.equal(r.codes.length, 3);
  assert.equal(new Set(r.codes.map((c) => c.code)).size, 3);
  for (const c of r.codes) {
    assert.match(c.code, /^Band-may5-[A-HJ-NP-Z2-9]{6}$/);
    assert.equal(c.url, checkUrl(o.base, "t1", c.code));
    const d = (await db.doc(`bands/b1/tickets/t1/codes/${c.code.toLowerCase()}`).get()).data();
    assert.deepEqual({ qty: d.qty, paid: d.paid, usedDays: d.usedDays, email: d.email }, { qty: 1, paid: true, usedDays: [], email: "fan@example.com" });
  }
  assert.equal((await db.doc("bands/b1/tickets/t1").get()).data().paidCount, 5);
  const sales = (await db.collection("bands/b1/sales").get()).docs.map((d) => d.data());
  assert.equal(sales.length, 1);
  assert.equal(sales[0].total, 30); assert.equal(sales[0].method, "card"); assert.equal(sales[0].lines[0].qty, 3);
  // Stripe delivers the same event again: nothing is created twice
  const again = await createPaidCodes(db, o);
  assert.equal(again.created, false);
  assert.deepEqual(again.codes.map((c) => c.code).sort(), r.codes.map((c) => c.code).sort());
  assert.equal((await db.collection("bands/b1/tickets/t1/codes").get()).size, 3);
  assert.equal((await db.doc("bands/b1/tickets/t1").get()).data().paidCount, 5);
  assert.equal((await db.collection("bands/b1/sales").get()).size, 1);
});

test("a ticket that does not exist is refused and nothing is written", async () => {
  await assert.rejects(createPaidCodes(db, { bandId: "b1", ticketId: "nope", qty: 1, orderId: "cs_test_2", email: "x@y.z", base: "https://x" }), /not found/);
  assert.equal((await db.doc("bands/b1/ticketOrders/cs_test_2").get()).exists, false);
});

test("the PDF has one page per ticket and copes with Slovak letters and long names", async () => {
  const tickets = [1, 2, 3].map((i) => ({ code: `Band-may5-ABC12${i}`, url: `https://bandmate.shop/b/b1/listok/t1?k=Band-may5-ABC12${i}` }));
  const bytes = await buildTicketsPdf({ bandName: "Žltý Šašo & Čučoriedky", ticketName: "Veľký letný koncert v Košiciach pod holým nebom s hosťami z celého sveta", dateText: "29.11.2026 – 30.11.2026", place: "Námestie ľudí 5, Košice", time: "20:00", lang: "sk" }, tickets);
  assert.equal(Buffer.from(bytes).subarray(0, 5).toString(), "%PDF-");
  assert.equal((await PDFDocument.load(bytes)).getPageCount(), 3);
  const en = await buildTicketsPdf({ bandName: "B", ticketName: "Gig", dateText: "1.1.2027", place: "", time: "", lang: "en" }, tickets.slice(0, 1));
  assert.equal((await PDFDocument.load(en)).getPageCount(), 1);
});

test("the e-mail goes through Resend with the PDF attached and fails loudly when Resend refuses", async () => {
  let seen;
  const okFetch = async (url, init) => { seen = { url, init }; return { ok: true, status: 200, text: async () => "" }; };
  const mail = ticketMail("sk", { bandName: "Kapela <b>", ticketName: "Koncert", dateText: "1.1.2027", qty: 2 });
  assert.match(mail.subject, /Tvoje lístky/);
  assert.ok(!mail.html.includes("<b>Kapela"), "html is escaped");
  await sendMail(okFetch, "re_test", { from: "BandMate <t@bandmate.shop>", to: "fan@example.com", ...mail, attachments: [{ filename: "t.pdf", content: "AAAA" }] });
  assert.equal(seen.url, "https://api.resend.com/emails");
  assert.equal(seen.init.headers.Authorization, "Bearer re_test");
  const body = JSON.parse(seen.init.body);
  assert.equal(body.to, "fan@example.com"); assert.equal(body.attachments[0].filename, "t.pdf");
  await assert.rejects(sendMail(async () => ({ ok: false, status: 403, text: async () => "domain not verified" }), "k", { from: "a", to: "b", subject: "s", html: "h" }), /mail failed 403/);
});

test("a paid merch order takes the pieces out of stock, updates the public hints, records the sale and is idempotent", async () => {
  await db.doc("bands/m1").set({ name: "M", status: "active" });
  await db.doc("bands/m1/settings/public").set({ bandName: "M", stockView: { count: true, low: true, threshold: 3 } });
  await db.doc("bands/m1/items/shirtM").set({ name: "Shirt", variant: "M", price: 20, visible: true, soldOut: false });
  await db.doc("bands/m1/items/shirtL").set({ name: "Shirt", variant: "L", price: 20, visible: true, soldOut: false });
  await db.doc("bands/m1/stock/shirtM").set({ qty: 5 });
  await db.doc("bands/m1/stock/shirtL").set({ qty: 2 });
  const lines = [{ kind: "bundle", refId: "b1", label: "Combo", detail: "Shirt M, Shirt L", price: 30, qty: 2, picks: [{ itemId: "shirtM", qty: 2 }, { itemId: "shirtL", qty: 2 }] }];
  const r = await createMerchOrder(db, { bandId: "m1", orderId: "cs_m_1", email: "fan@example.com", lines, now: 5 });
  assert.equal(r.created, true); assert.equal(r.shortage, false); assert.equal(r.total, 60);
  assert.equal((await db.doc("bands/m1/stock/shirtM").get()).data().qty, 3);
  assert.equal((await db.doc("bands/m1/stock/shirtL").get()).data().qty, 0);
  const m = (await db.doc("bands/m1/items/shirtM").get()).data();
  assert.deepEqual({ soldOut: m.soldOut, left: m.left, low: m.low }, { soldOut: false, left: 3, low: true });
  assert.equal((await db.doc("bands/m1/items/shirtL").get()).data().soldOut, true);
  const sales = (await db.collection("bands/m1/sales").get()).docs.map((d) => d.data());
  assert.equal(sales.length, 1);
  assert.deepEqual({ total: sales[0].total, method: sales[0].method, undone: sales[0].undone, kind: sales[0].lines[0].kind, picks: sales[0].lines[0].picks.length }, { total: 60, method: "card", undone: false, kind: "bundle", picks: 2 });
  const again = await createMerchOrder(db, { bandId: "m1", orderId: "cs_m_1", email: "fan@example.com", lines, now: 6 });
  assert.equal(again.created, false);
  assert.equal((await db.doc("bands/m1/stock/shirtM").get()).data().qty, 3);
  assert.equal((await db.collection("bands/m1/sales").get()).size, 1);
});

test("a paid merch order for more than is left never goes below zero and is flagged", async () => {
  await db.doc("bands/m1/items/cap").set({ name: "Cap", variant: "", price: 10, visible: true, soldOut: false });
  await db.doc("bands/m1/stock/cap").set({ qty: 1 });
  const lines = [{ kind: "item", refId: "cap", label: "Cap", price: 10, qty: 2, picks: [{ itemId: "cap", qty: 2 }] }];
  const r = await createMerchOrder(db, { bandId: "m1", orderId: "cs_m_2", email: "fan@example.com", lines });
  assert.equal(r.shortage, true);
  assert.equal((await db.doc("bands/m1/stock/cap").get()).data().qty, 0);
  const sale = (await db.collection("bands/m1/sales").get()).docs.map((d) => d.data()).find((x) => x.lines[0].refId === "cap");
  assert.match(sale.lines[0].detail, /stock short/);
});

test("the merch receipt is in the buyer's language and escapes names", () => {
  const sk = merchMail("sk", { bandName: "A<B>", lines: [{ label: "Tričko M", qty: 2 }], totalText: "43,86 €" });
  assert.match(sk.html, /2× Tričko M/); assert.match(sk.html, /A&lt;B&gt;/); assert.match(sk.html, /osobne/);
  assert.match(merchMail("en", { bandName: "A", lines: [], totalText: "1 €" }).html, /in person/);
});

test("the ECB rates XML is parsed, and anything odd is refused", () => {
  const xml = `<?xml version="1.0"?><gesmes:Envelope><Cube><Cube time='2026-11-27'><Cube currency='USD' rate='1.0542'/><Cube currency='CZK' rate='25.205'/><Cube currency='HUF' rate='408.5'/><Cube currency='PLN' rate='4.2'/><Cube currency='GBP' rate='0.83'/><Cube currency='CHF' rate='0.94'/></Cube></Cube></gesmes:Envelope>`;
  const r = parseEcbRates(xml);
  assert.equal(r.date, "2026-11-27"); assert.equal(r.base, "EUR");
  assert.deepEqual({ EUR: r.rates.EUR, CZK: r.rates.CZK, HUF: r.rates.HUF }, { EUR: 1, CZK: 25.205, HUF: 408.5 });
  assert.equal(parseEcbRates("<html>error</html>"), null);
  assert.equal(parseEcbRates("<Cube time='2026-11-27'><Cube currency='USD' rate='abc'/></Cube>"), null);
});

test("pause hides online payments for fans and keeps the Stripe account; resume brings them back; a late account.updated never overrides a pause", async () => {
  await db.doc("bands/p1").set({ name: "P", status: "active" });
  await db.doc("bands/p1/settings/payments").set({ stripeAccountId: "acct_1", chargesEnabled: true, payoutsEnabled: true });
  const stripe = { accounts: { del: async () => ({}) } };
  const pay = async () => (await db.doc("bands/p1/settings/payments").get()).data();
  const pub = async () => (await db.doc("bands/p1/settings/public").get()).data();
  await applyPaymentsAction(db, stripe, "p1", "pause");
  assert.equal((await pay()).paused, true); assert.equal((await pay()).stripeAccountId, "acct_1"); assert.equal((await pub()).onlineOff, true);
  await applyAccountUpdate(db, { id: "acct_1", metadata: { bandId: "p1" }, charges_enabled: true, payouts_enabled: true, details_submitted: true });
  assert.equal((await pub()).onlineOff, true); // still paused
  await applyPaymentsAction(db, stripe, "p1", "resume");
  assert.equal((await pay()).paused, false); assert.equal((await pub()).onlineOff, false);
});

test("disconnect removes the Stripe account and the link; it is refused (nothing changes) while Stripe won't delete; a late event for the old account is ignored", async () => {
  await db.doc("bands/p2").set({ name: "P", status: "active" });
  await db.doc("bands/p2/settings/payments").set({ stripeAccountId: "acct_2", chargesEnabled: true, payoutsEnabled: true });
  const failing = { accounts: { del: async () => { const e = new Error("balance is not zero"); e.code = "account_invalid"; throw e; } } };
  await assert.rejects(applyPaymentsAction(db, failing, "p2", "disconnect"), (e) => e instanceof PaymentsError && /balance/.test(e.message));
  assert.equal((await db.doc("bands/p2/settings/payments").get()).exists, true);
  let deleted = null;
  await applyPaymentsAction(db, { accounts: { del: async (id) => { deleted = id; return {}; } } }, "p2", "disconnect");
  assert.equal(deleted, "acct_2");
  assert.equal((await db.doc("bands/p2/settings/payments").get()).exists, false);
  assert.equal((await db.doc("bands/p2/settings/public").get()).data().onlineOff, true);
  assert.equal(await applyAccountUpdate(db, { id: "acct_2", metadata: { bandId: "p2" }, charges_enabled: true, payouts_enabled: true }), false);
  assert.equal((await db.doc("bands/p2/settings/payments").get()).exists, false);
  await assert.rejects(applyPaymentsAction(db, failing, "p2", "pause"), PaymentsError); // nothing to pause any more
});

test("an account.updated for the current account sets the public flag from the real status", async () => {
  await db.doc("bands/p3").set({ name: "P", status: "active" });
  await db.doc("bands/p3/settings/payments").set({ stripeAccountId: "acct_3" });
  await applyAccountUpdate(db, { id: "acct_3", metadata: { bandId: "p3" }, charges_enabled: false, payouts_enabled: false });
  assert.equal((await db.doc("bands/p3/settings/public").get()).data().onlineOff, true);
  await applyAccountUpdate(db, { id: "acct_3", metadata: { bandId: "p3" }, charges_enabled: true, payouts_enabled: true, details_submitted: true });
  assert.equal((await db.doc("bands/p3/settings/public").get()).data().onlineOff, false);
  assert.equal(await applyAccountUpdate(db, { id: "acct_other", metadata: { bandId: "p3" }, charges_enabled: true, payouts_enabled: true }), false);
});

async function doorFixture(b) {
  await db.doc(`bands/${b}`).set({ name: "D", status: "active" });
  await db.doc(`bands/${b}/tickets/t1`).set({ name: "Gig", prefix: "Band-may5", price: 10, paidCount: 0, visible: true });
  await db.doc(`bands/${b}/tickets/t2`).set({ name: "Other", prefix: "Oth-x", price: 10, paidCount: 0, visible: true });
  const c = (t, id, over) => db.doc(`bands/${b}/tickets/${t}/codes/${id.toLowerCase()}`).set({ code: id, qty: 2, createdAt: 1, paid: true, usedDays: [], email: "buyer@example.com", ...over });
  await c("t1", "Band-may5-AAAAAA", {}); await c("t1", "Band-may5-BBBBBB", { paid: false }); await c("t2", "Oth-x-CCCCCC", {});
}

test("door pass: scans a paid code once per day, never shows buyer data, refuses unpaid / other concert / unknown", async () => {
  await doorFixture("d1");
  const { id, pin } = await createDoorPass(db, { bandId: "d1", ticketId: "t1", label: "Vstup", expiresAt: Date.now() + 1e9 });
  assert.match(pin, /^\d{6}$/);
  const scan = (text, today = "2026-11-29") => doorScan(db, { bandId: "d1", token: id, text, today });
  const url = "https://bandmate.shop/b/d1/listok/t1?k=Band-may5-AAAAAA";
  const a = await scan(url);
  assert.deepEqual({ r: a.result, q: a.qty }, { r: "ok", q: 2 }); assert.equal(JSON.stringify(a).includes("buyer@"), false);
  assert.equal((await scan(url)).result, "alreadyUsed");
  assert.equal((await scan(url, "2026-11-30")).result, "ok"); // valid again the next day
  assert.equal((await scan("band-may5-aaaaaa")).result, "alreadyUsed"); // typed code works, case-insensitive
  assert.equal((await scan("https://x/listok/t1?k=Band-may5-BBBBBB")).result, "unpaid");
  assert.equal((await db.doc("bands/d1/tickets/t1/codes/band-may5-bbbbbb").get()).data().usedDays.length, 0); // unpaid is not marked
  assert.equal((await scan("https://x/listok/t2?k=Oth-x-CCCCCC")).result, "otherTicket");
  assert.equal((await scan("Oth-x-CCCCCC")).result, "notFound"); // a bare code of another concert is not found under this pass
  assert.equal((await scan("nonsense")).result, "notFound");
  assert.deepEqual(await doorInfo(db, "d1", id), { ticketId: "t1", label: "Vstup" });
});

test("door pass: PIN opens it, wrong PINs lock the entry for a while, revoked/expired/unknown passes are refused", async () => {
  await doorFixture("d2");
  const p = await createDoorPass(db, { bandId: "d2", ticketId: "t1", label: "A", expiresAt: Date.now() + 1e9 });
  const q = await createDoorPass(db, { bandId: "d2", ticketId: "t1", label: "B", expiresAt: Date.now() + 1e9 });
  assert.notEqual(p.pin, q.pin);
  assert.equal((await openDoorByPin(db, "d2", p.pin)).token, p.id);
  const now = Date.now();
  const wrong = p.pin === "000000" ? "111111" : "000000";
  for (let i = 0; i < 8; i++) await assert.rejects(openDoorByPin(db, "d2", wrong, now), (e) => e instanceof DoorError && e.kind === "invalid");
  await assert.rejects(openDoorByPin(db, "d2", p.pin, now + 1000), (e) => e instanceof DoorError && e.kind === "locked"); // even the right PIN waits
  assert.equal((await openDoorByPin(db, "d2", p.pin, now + 16 * 60 * 1000)).token, p.id); // lock over
  await db.doc(`bands/d2/doorPasses/${p.id}`).update({ revoked: true });
  await assert.rejects(doorScan(db, { bandId: "d2", token: p.id, text: "x", today: "2026-11-29" }), (e) => e instanceof DoorError && e.kind === "gone");
  await assert.rejects(openDoorByPin(db, "d2", p.pin, now + 17 * 60 * 1000), DoorError);
  const e = await createDoorPass(db, { bandId: "d2", ticketId: "t1", label: "old", expiresAt: 5, now: 1 });
  await assert.rejects(doorInfo(db, "d2", e.id, 10), (x) => x.kind === "gone");
  await assert.rejects(doorInfo(db, "d2", "nope"), (x) => x.kind === "invalid");
});

test("online payment terms: the band must accept the CURRENT version before onboarding; the app and the server agree on the version", () => {
  assert.equal(serverTerms, clientTerms);
  assert.throws(() => termsConsent(undefined, false, { uid: "u1" }), PaymentsError);
  assert.throws(() => termsConsent({ termsVersion: "old" }, false, { uid: "u1" }), PaymentsError); // a new version needs a new consent
  const c = termsConsent(undefined, true, { uid: "u1", email: "a@b.c" }, 123);
  assert.deepEqual(c, { termsVersion: serverTerms, termsAcceptedAt: 123, termsAcceptedBy: "u1", termsAcceptedEmail: "a@b.c" });
  assert.deepEqual(termsConsent({ termsVersion: serverTerms }, false, { uid: "u1" }), {}); // already accepted: nothing to store, no checkbox needed
});

test("every receipt says the band is the seller and handles complaints and refunds", () => {
  const t = ticketMail("sk", { bandName: "Kapela & Co", ticketName: "Gig", dateText: "1.1.2027", qty: 1 });
  assert.match(t.html, /Predávajúcim je Kapela &amp; Co/); assert.match(t.html, /nie BandMate/);
  assert.match(merchMail("en", { bandName: "Band", lines: [], totalText: "1 €" }).html, /Complaints and refunds are handled by the band/);
});
