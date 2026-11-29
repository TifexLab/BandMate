// Calls to the BandMate server (functions/): Stripe Connect onboarding and ticket checkout. Both stay switched off until CARD_CHECKOUT_ENABLED (lib/plans.ts) is true.
import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../firebase";

const functions = () => getFunctions(app, "europe-west1");

/** Band admin: open Stripe's own form for the band's payout account (IBAN + identity). Returns the Stripe URL to go to. */
export async function startConnectOnboarding(bandId: string, acceptTerms = false): Promise<string> {
  const r = await httpsCallable<{ bandId: string; acceptTerms: boolean }, { url: string }>(functions(), "createConnectLink")({ bandId, acceptTerms });
  return r.data.url;
}

/** Fan: pay for `qty` tickets by card. Returns the Stripe Checkout URL to go to. */
export async function startTicketCheckout(bandId: string, ticketId: string, qty: number, lang: string): Promise<string> {
  const r = await httpsCallable<{ bandId: string; ticketId: string; qty: number; lang: string }, { url: string }>(functions(), "createTicketCheckout")({ bandId, ticketId, qty, lang });
  return r.data.url;
}

export interface MerchCheckoutLine { kind: "item" | "bundle"; refId: string; qty: number; picks?: { itemId: string; qty: number }[] }

/** Fan: pay for merch online (a cart of up to 10 lines; for a bundle also the chosen sizes). Returns the Stripe Checkout URL. */
export async function startMerchCheckout(o: { bandId: string; lines: MerchCheckoutLine[]; lang: string }): Promise<string> {
  const r = await httpsCallable<typeof o, { url: string }>(functions(), "createMerchCheckout")(o);
  return r.data.url;
}

/** Band admin: pause online payments (the Stripe account stays), resume them, or disconnect completely (removes the Stripe account; refused while money is still to be paid out). */
export async function setCardPayments(bandId: string, action: "pause" | "resume" | "disconnect"): Promise<void> {
  await httpsCallable<{ bandId: string; action: string }, { ok: boolean }>(functions(), "setCardPayments")({ bandId, action });
}

/** Band admin: a one-time link into the Stripe Express Dashboard (balance, payments, payouts, bank account). Returns the URL to go to. */
export async function openStripeDashboard(bandId: string): Promise<string> {
  return (await httpsCallable<{ bandId: string }, { url: string }>(functions(), "createStripeDashboardLink")({ bandId })).data.url;
}
