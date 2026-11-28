// "Show prices in other currencies": the band's own prices stay in its main currency (settings.currency); fans additionally see approximate prices in the
// currencies the band switched on. Rates = the ECB's daily reference rates (EUR base) that the server stores in `rates/latest` (functions: updateRates);
// the band may override one currency's rate by hand. Display only: payments (Stripe, bank QR/links) stay in the main currency.
import { useEffect, useState } from "react";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";

export interface RatesDoc { base: "EUR"; date: string; rates: Record<string, number> }

/** Currencies a band can switch on. `step` = rounding of the shown amount so prices look natural (HUF to tens, CZK to whole crowns, ...). */
export const EXTRA_CURRENCIES: { code: string; symbol: string; step: number; prefix?: boolean }[] = [
  { code: "EUR", symbol: "€", step: 0.1 },
  { code: "CZK", symbol: "Kč", step: 1 },
  { code: "HUF", symbol: "Ft", step: 10 },
  { code: "PLN", symbol: "zł", step: 1 },
  { code: "GBP", symbol: "£", step: 0.1, prefix: true },
  { code: "USD", symbol: "$", step: 0.1, prefix: true },
  { code: "CHF", symbol: "CHF", step: 0.1 },
  { code: "SEK", symbol: "SEK", step: 1 },
  { code: "DKK", symbol: "DKK", step: 1 },
  { code: "NOK", symbol: "NOK", step: 1 },
  { code: "RON", symbol: "lei", step: 1 },
];

/** The band's main-currency symbol -> ISO code (null when unclear, e.g. "kr" can be SEK, DKK or NOK: nothing is converted then). */
export const isoOfSymbol = (symbol: string): string | null => ({ "€": "EUR", "Kč": "CZK", "zł": "PLN", "Ft": "HUF", "£": "GBP", "$": "USD", "CHF": "CHF", "lei": "RON" } as Record<string, string>)[symbol] ?? null;

let cache: Promise<RatesDoc | null> | null = null;
export const fetchRates = (): Promise<RatesDoc | null> => {
  cache ??= getDoc(doc(db, "rates", "latest")).then((s) => (s.exists() ? (s.data() as RatesDoc) : null)).catch(() => null);
  return cache;
};
export function useRates(enabled = true): RatesDoc | null {
  const [r, setR] = useState<RatesDoc | null>(null);
  useEffect(() => { if (enabled) fetchRates().then(setR); }, [enabled]);
  return r;
}

/** How many `target` units 1 unit of the main currency is worth: the band's manual override if set, else the ECB rate (null = unknown). */
export function rateFor(target: string, baseSymbol: string, rates: RatesDoc | null, overrides?: Record<string, number>): number | null {
  const o = overrides?.[target];
  if (typeof o === "number" && o > 0) return o;
  const base = isoOfSymbol(baseSymbol);
  if (!base || !rates?.rates[target] || !rates.rates[base]) return null;
  return rates.rates[target] / rates.rates[base];
}

/** "4 800 Ft" style text for an amount already converted (rounded to the currency's natural step). */
export function formatConverted(value: number, code: string, locale = "sk-SK"): string {
  const c = EXTRA_CURRENCIES.find((x) => x.code === code);
  if (!c) return `${value} ${code}`;
  const rounded = Math.max(c.step, Math.round(value / c.step) * c.step);
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: c.step < 1 ? 2 : 0, minimumFractionDigits: 0 }).format(Math.round(rounded * 100) / 100);
  return c.prefix ? `${c.symbol}${num}` : `${num} ${c.symbol}`;
}

/** Approximate prices of `amount` (in the main currency) in each switched-on currency that has a known rate. */
export function altPrices(amount: number, baseSymbol: string, codes: string[] | undefined, rates: RatesDoc | null, overrides: Record<string, number> | undefined, locale?: string): string[] {
  const base = isoOfSymbol(baseSymbol);
  const out: string[] = [];
  for (const code of codes ?? []) {
    if (code === base) continue;
    const r = rateFor(code, baseSymbol, rates, overrides);
    if (r && amount > 0) out.push(formatConverted(amount * r, code, locale));
  }
  return out;
}
