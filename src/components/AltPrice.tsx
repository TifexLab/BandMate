import { useSettings } from "../state/settings";
import { useT, currentLocale } from "../i18n";
import { altPrices, useRates } from "../lib/rates";

/** Small "≈ 4 800 Ft · ≈ 290 Kč" line under a price, for the currencies the band switched on (renders nothing when none, or no rate is known). */
export default function AltPrice({ amount, plus, note }: { amount: number; plus?: boolean; note?: boolean }) {
  const t = useT();
  const { settings } = useSettings();
  const on = !!settings.extraCurrencies?.length;
  const rates = useRates(on);
  if (!on) return null;
  const list = altPrices(amount, settings.currency, settings.extraCurrencies, rates, settings.rateOverrides, currentLocale());
  if (!list.length) return null;
  return (
    <span className="altprice">
      {list.map((p) => `≈ ${p}${plus ? "+" : ""}`).join(" · ")}
      {note && <small>{t("cur.note")}</small>}
    </span>
  );
}
