// Exchange rates for the "show prices in other currencies" feature: the European Central Bank's daily reference rates (free, no key), base EUR.
// A scheduled function stores them in the public top-level doc `rates/latest`; fans' browsers read that doc, never a third party.
export const ECB_URL = "https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml";

export interface Rates { base: "EUR"; date: string; rates: Record<string, number> }

/** Reads the ECB XML: `<Cube time='2026-11-27'>` with `<Cube currency='USD' rate='1.0542'/>` rows. Returns null for anything that does not look right. */
export function parseEcbRates(xml: string): Rates | null {
  const date = /<Cube[^>]*\btime=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
  if (!date) return null;
  const rates: Record<string, number> = { EUR: 1 };
  const re = /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([0-9.]+)['"]/g;
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const v = Number(m[2]);
    if (Number.isFinite(v) && v > 0) rates[m[1]] = v;
  }
  return Object.keys(rates).length > 5 ? { base: "EUR", date, rates } : null;
}
