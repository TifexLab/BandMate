// Version of the "Online payment terms" a band accepts before it starts Stripe Connect onboarding. MIRRORS PAYMENT_TERMS_VERSION in functions/src/paymentsAdmin.ts
// (a test compares them). Change BOTH whenever the terms text (pterms.* in src/i18n) changes: bands then have to accept the new version.
export const PAYMENT_TERMS_VERSION = "2026-11-29";
