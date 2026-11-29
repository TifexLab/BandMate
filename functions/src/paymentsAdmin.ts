// A band's online payments (Stripe Connect) can be paused, resumed or disconnected by the band's admin, and the Stripe webhook keeps the status in step.
// `settings/payments` (server-written, staff read) holds the Stripe account + status + `paused`; `settings/public.onlineOff` is the PUBLIC flag fans' pages read
// to hide the online-payment option (fans can't read `settings/payments`).
import { type Firestore } from "firebase-admin/firestore";

/** Version of the online-payment terms a band must have accepted before onboarding (mirror of src/lib/paymentTerms.ts; a test compares them). */
export const PAYMENT_TERMS_VERSION = "2026-11-29";

/** What to store when a band admin accepts the terms. Needs the checkbox (`accept`) unless this very version was already accepted. Returns the fields to merge into `settings/payments`. */
export function termsConsent(existing: { termsVersion?: string } | undefined, accept: boolean, by: { uid: string; email?: string }, now = Date.now()): Record<string, unknown> {
  if (existing?.termsVersion === PAYMENT_TERMS_VERSION) return {};
  if (!accept) throw new PaymentsError("Please read and accept the online payment terms first.");
  return { termsVersion: PAYMENT_TERMS_VERSION, termsAcceptedAt: now, termsAcceptedBy: by.uid, termsAcceptedEmail: by.email ?? "" };
}

export type PaymentsAction = "pause" | "resume" | "disconnect";
/** A refusal the admin should read (shown as is). */
export class PaymentsError extends Error {}

interface StripeLike { accounts: { del(id: string): Promise<unknown> } }
interface PaymentsDoc { stripeAccountId?: string; chargesEnabled?: boolean; payoutsEnabled?: boolean; paused?: boolean }

export async function applyPaymentsAction(db: Firestore, stripe: StripeLike, bandId: string, action: PaymentsAction, now = Date.now()): Promise<void> {
  const payRef = db.doc(`bands/${bandId}/settings/payments`);
  const pubRef = db.doc(`bands/${bandId}/settings/public`);
  const d = ((await payRef.get()).data() ?? {}) as PaymentsDoc;
  if (!d.stripeAccountId) throw new PaymentsError("Online payments are not set up for this band.");
  if (action === "pause") {
    await payRef.set({ paused: true, updatedAt: now }, { merge: true });
    await pubRef.set({ onlineOff: true }, { merge: true });
  } else if (action === "resume") {
    await payRef.set({ paused: false, updatedAt: now }, { merge: true });
    await pubRef.set({ onlineOff: !(d.chargesEnabled && d.payoutsEnabled) }, { merge: true });
  } else {
    try {
      await stripe.accounts.del(d.stripeAccountId);
    } catch (e) {
      const err = e as { code?: string; message?: string };
      if (err.code !== "resource_missing") throw new PaymentsError(`Stripe could not remove the account yet: ${err.message ?? "unknown error"}`); // e.g. money still to be paid out
    }
    await payRef.delete();
    await pubRef.set({ onlineOff: true }, { merge: true });
  }
}

/** Stripe's `account.updated` for a band's connected account. Applied ONLY to the account the band currently has (a late event for a disconnected/deleted account must not bring it back). */
export async function applyAccountUpdate(db: Firestore, a: { id: string; metadata?: Record<string, string> | null; charges_enabled?: boolean; payouts_enabled?: boolean; details_submitted?: boolean }, now = Date.now()): Promise<boolean> {
  const bandId = a.metadata?.bandId;
  if (!bandId) return false;
  const payRef = db.doc(`bands/${bandId}/settings/payments`);
  const d = (await payRef.get()).data() as PaymentsDoc | undefined;
  if (!d || d.stripeAccountId !== a.id) return false;
  const active = !!a.charges_enabled && !!a.payouts_enabled;
  await payRef.set({ chargesEnabled: !!a.charges_enabled, payoutsEnabled: !!a.payouts_enabled, detailsSubmitted: !!a.details_submitted, updatedAt: now }, { merge: true });
  await db.doc(`bands/${bandId}/settings/public`).set({ onlineOff: !!d.paused || !active }, { merge: true });
  return true;
}
