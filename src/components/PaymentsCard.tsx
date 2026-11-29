import { useState } from "react";
import { bandPath } from "../lib/scope";
import { openStripeDashboard, setCardPayments, startConnectOnboarding } from "../lib/stripe";
import { useAuth } from "../state/auth";
import { useToast } from "../state/toast";
import { errorText } from "../lib/format";
import { useLiveDoc } from "../lib/live";
import { BANDMATE_FEE_CENTS, bandReceivesCents, serviceFeeCents, totalChargeCents } from "../lib/fees";
import { CARD_CHECKOUT_ENABLED } from "../lib/plans";
import { money } from "../lib/format";
import { useSettings } from "../state/settings";
import { useTenant } from "../state/tenant";
import { useT } from "../i18n";
import { Sheet } from "./ui";
import { PAYMENT_TERMS_VERSION } from "../lib/paymentTerms";
import { platformUrl } from "../lib/host";
import type { PaymentsState } from "../types";

/** Settings card: take card payments through Stripe (tickets, later merch). Pay as you go: a fee per payment, no monthly fee. */
export default function PaymentsCard() {
  const t = useT();
  const { bandId } = useTenant();
  const { settings } = useSettings();
  const { profile } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const doc = useLiveDoc<PaymentsState>(() => bandPath("settings/payments"), `payments-${bandId}`);
  const p = doc.data;
  const cur = settings.currency;
  const state = p?.paused && p?.stripeAccountId ? "paused" : p?.chargesEnabled && p?.payoutsEnabled ? "active" : p?.stripeAccountId ? "pending" : "off";
  const isAdmin = profile?.role === "admin";
  const consented = p?.termsVersion === PAYMENT_TERMS_VERSION;
  const [accept, setAccept] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [typed, setTyped] = useState("");
  const [err, setErr] = useState("");
  const run = (action: "pause" | "resume" | "disconnect", done: string) => {
    setBusy(true);
    setErr("");
    setCardPayments(bandId, action)
      .then(() => { toast(done); setConfirm(false); setTyped(""); })
      .catch((e) => (action === "disconnect" ? setErr(errorText(e)) : toast(errorText(e))))
      .finally(() => setBusy(false));
  };
  const example = 1000;
  const bm = money(BANDMATE_FEE_CENTS / 100, cur);

  return (
    <section className="card">
      <h2 className="card-h">{t("sp.title")}</h2>
      <p className="note">{t("sp.lead")}</p>
      <p className="notice">{t("pterms.short")} <a href={platformUrl("/payment-terms")} target="_blank" rel="noopener noreferrer">{t("pterms.link")}</a></p>
      <p><b>{t(`sp.state.${state}` as "sp.state.off")}</b></p>
      <ul className="plainlist">
        <li>{t("sp.how1")}</li>
        <li>{t("sp.how2", { fee: bm })}</li>
        <li>{t("sp.how3", { price: money(example / 100, cur), total: money(totalChargeCents(example) / 100, cur), fee: money(serviceFeeCents(example) / 100, cur), net: money(bandReceivesCents(example) / 100, cur) })}</li>
        <li>{t("sp.how4")}</li>
        <li>{t("sp.how5")}</li>
      </ul>
      {(state === "active" || state === "paused") && isAdmin && (
        <>
          <button className="btn primary block" disabled={busy} onClick={() => { setBusy(true); openStripeDashboard(bandId).then((url) => { window.location.href = url; }).catch((e) => { toast(errorText(e)); setBusy(false); }); }}>{t("sp.dashboard")}</button>
          <p className="hint">{t("sp.dashboardHint")}</p>
        </>
      )}
      {state === "active" && isAdmin && (
        <button className="btn ghost block" disabled={busy} onClick={() => run("pause", t("sp.pausedToast"))}>{t("sp.pause")}</button>
      )}
      {state === "paused" && isAdmin && (
        <>
          <p className="hint">{t("sp.pausedHint")}</p>
          <button className="btn primary block" disabled={busy} onClick={() => run("resume", t("sp.resumedToast"))}>{t("sp.resume")}</button>
        </>
      )}
      {state !== "active" && state !== "paused" && (
        <>
        {!consented && (
          <label className="check terms-check">
            <input type="checkbox" checked={accept} disabled={!isAdmin} onChange={(e) => setAccept(e.target.checked)} />
            <span>{t("pterms.agree")} <a href={platformUrl("/payment-terms")} target="_blank" rel="noopener noreferrer">{t("pterms.link")}</a></span>
          </label>
        )}
        <button className="btn primary block" disabled={!CARD_CHECKOUT_ENABLED || busy || profile?.role !== "admin" || (!consented && !accept)}
          onClick={() => { setBusy(true); startConnectOnboarding(bandId, accept).then((url) => { window.location.href = url; }).catch((e) => { toast(errorText(e)); setBusy(false); }); }}>
          {state === "pending" ? t("sp.continue") : t("sp.enable")}{!CARD_CHECKOUT_ENABLED && <span className="soon"> · {t("plan.soon")}</span>}
        </button>
        {CARD_CHECKOUT_ENABLED && profile?.role !== "admin" && <p className="hint">{t("sp.adminOnly")}</p>}
        </>
      )}
      {state !== "off" && isAdmin && (
        <button className="btn ghost block" disabled={busy} onClick={() => { setConfirm(true); setTyped(""); setErr(""); }}>{t("sp.disconnect")}</button>
      )}
      {confirm && (
        <Sheet title={t("sp.disconnectTitle")} onClose={() => !busy && setConfirm(false)}>
          <p className="note">{t("sp.disconnectWarn")}</p>
          <div className="field">
            <label htmlFor="spConfirm">{t("sp.disconnectType", { id: bandId })}</label>
            <input id="spConfirm" value={typed} autoCapitalize="none" autoCorrect="off" spellCheck={false} disabled={busy} onChange={(e) => setTyped(e.target.value)} />
          </div>
          {err && <p className="hint err">{err}</p>}
          <button className="btn danger block" disabled={typed.trim() !== bandId || busy} onClick={() => run("disconnect", t("sp.disconnectedToast"))}>{busy ? t("sp.disconnecting") : t("sp.disconnectGo")}</button>
          <button className="btn ghost block" disabled={busy} onClick={() => setConfirm(false)}>{t("common.cancel")}</button>
        </Sheet>
      )}
    </section>
  );
}
