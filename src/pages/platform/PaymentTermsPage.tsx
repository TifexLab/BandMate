import { PAYMENT_TERMS_VERSION } from "../../lib/paymentTerms";
import { useT, type Key } from "../../i18n";
import LangSwitch from "../../components/LangSwitch";

const SECTIONS: [Key, Key][] = [
  ["pterms.s1h", "pterms.s1t"], ["pterms.s2h", "pterms.s2t"], ["pterms.s3h", "pterms.s3t"], ["pterms.s4h", "pterms.s4t"],
  ["pterms.s5h", "pterms.s5t"], ["pterms.s6h", "pterms.s6t"], ["pterms.s7h", "pterms.s7t"], ["pterms.s8h", "pterms.s8t"],
  ["pterms.s9h", "pterms.s9t"], ["pterms.s10h", "pterms.s10t"], ["pterms.s11h", "pterms.s11t"], ["pterms.s12h", "pterms.s12t"],
];

/** The terms a band accepts before it starts Stripe Connect onboarding (public, on the BandMate address). Text: pterms.* in src/i18n; change PAYMENT_TERMS_VERSION (and the server's copy) whenever it changes. */
export default function PaymentTermsPage() {
  const t = useT();
  return (
    <main className="page">
      <div className="wrap">
        <div className="card-top"><span /><LangSwitch /></div>
        <h1>{t("pterms.title")}</h1>
        <p className="note">{t("pterms.version", { v: PAYMENT_TERMS_VERSION })}</p>
        {SECTIONS.map(([h, body]) => (
          <section className="card" key={h}>
            <h2 className="card-h">{t(h)}</h2>
            <p>{t(body)}</p>
          </section>
        ))}
      </div>
    </main>
  );
}
