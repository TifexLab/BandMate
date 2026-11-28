import { useSettings } from "../state/settings";
import { useToast } from "../state/toast";
import { useT, currentLocale } from "../i18n";
import { saveDoc } from "../lib/ops";
import { errorText } from "../lib/format";
import { EXTRA_CURRENCIES, isoOfSymbol, rateFor, useRates } from "../lib/rates";
import { Toggle } from "./ui";

/** Settings: which other currencies fans see prices in (approximate, from the ECB's daily rates; the band can override a rate). Display only. */
export default function CurrenciesCard() {
  const t = useT();
  const { settings } = useSettings();
  const toast = useToast();
  const rates = useRates(true);
  const base = isoOfSymbol(settings.currency);
  const on = settings.extraCurrencies ?? [];
  const over = settings.rateOverrides ?? {};
  const save = (extraCurrencies: string[], rateOverrides: Record<string, number>) =>
    saveDoc("settings/public", { extraCurrencies, rateOverrides }).catch((e) => toast(errorText(e)));
  const num = (n: number) => new Intl.NumberFormat(currentLocale(), { maximumFractionDigits: 4 }).format(n);
  return (
    <section className="card">
      <h2 className="card-h">{t("cur.title")}</h2>
      <p className="note">{t("cur.lead")}</p>
      {!base ? (
        <p className="notice">{t("cur.unsupportedBase", { cur: settings.currency })}</p>
      ) : (
        <>
          {EXTRA_CURRENCIES.filter((c) => c.code !== base).map((c) => {
            const checked = on.includes(c.code);
            const auto = rateFor(c.code, settings.currency, rates, undefined);
            return (
              <div className="stack-sm" key={c.code}>
                <Toggle id={`cur${c.code}`} checked={checked} label={`${c.code} (${c.symbol})`}
                  onChange={(v) => save(v ? [...on, c.code] : on.filter((x) => x !== c.code), over)} />
                {checked && (
                  <div className="field">
                    <span className="hint">
                      {auto ? t("cur.autoRate", { base: settings.currency, rate: num(auto), cur: c.symbol, date: rates?.date ?? "" }) : t("cur.noRate")}
                    </span>
                    <label htmlFor={`rate${c.code}`}>{t("cur.override", { base: settings.currency, cur: c.symbol })}</label>
                    <input id={`rate${c.code}`} inputMode="decimal" defaultValue={over[c.code] ? String(over[c.code]) : ""} placeholder={auto ? num(auto) : ""}
                      onBlur={(e) => {
                        const v = Number(e.target.value.replace(",", "."));
                        const next = { ...over };
                        if (e.target.value.trim() && v > 0) next[c.code] = v; else delete next[c.code];
                        save(on, next);
                      }} />
                  </div>
                )}
              </div>
            );
          })}
          <p className="hint">{t("cur.note")}</p>
        </>
      )}
    </section>
  );
}
