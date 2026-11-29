import { useEffect, useState, type FormEvent } from "react";
import { useTenant } from "../state/tenant";
import { useSettings } from "../state/settings";
import { useT } from "../i18n";
import LangSwitch from "../components/LangSwitch";
import QrScanner from "../components/QrScanner";
import { doorOpen, doorScanCall, type DoorScanResult } from "../lib/door";
import { errorText } from "../lib/format";

/** Entrance check for ONE concert, no account: opened with the link (?k=token) or a 6-digit PIN a band admin created. A paid, unused ticket is marked used right on the scan. */
export default function DoorPage() {
  const t = useT();
  const { bandId } = useTenant();
  const { settings } = useSettings();
  const storeKey = `bandmate-door-${bandId}`;
  const [token, setToken] = useState<string | null>(null);
  const [concert, setConcert] = useState("");
  const [pin, setPin] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [booting, setBooting] = useState(true);
  const [result, setResult] = useState<DoorScanResult | null>(null);
  const [typed, setTyped] = useState("");
  const [scanKey, setScanKey] = useState(0);

  const remember = (v: string | null) => { try { v ? sessionStorage.setItem(storeKey, v) : sessionStorage.removeItem(storeKey); } catch { /* private mode */ } };
  const open = async (o: { token?: string; pin?: string }) => {
    setBusy(true);
    setErr("");
    try {
      const r = await doorOpen({ bandId, ...o });
      setToken(r.token);
      setConcert(r.ticketName);
      remember(r.token);
      if (new URLSearchParams(window.location.search).has("k")) window.history.replaceState(null, "", window.location.pathname); // keep the secret out of the address bar
    } catch (e) {
      remember(null);
      setErr(errorText(e));
    } finally {
      setBusy(false);
      setBooting(false);
    }
  };
  useEffect(() => {
    let saved: string | null = null;
    try { saved = sessionStorage.getItem(storeKey); } catch { /* private mode */ }
    const k = new URLSearchParams(window.location.search).get("k") || saved;
    if (k) void open({ token: k });
    else setBooting(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const check = async (text: string) => {
    if (!token) return;
    setBusy(true);
    try {
      setResult(await doorScanCall({ bandId, token, text }));
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const next = () => { setResult(null); setTyped(""); setErr(""); setScanKey((k) => k + 1); };
  const submitPin = (e: FormEvent) => { e.preventDefault(); void open({ pin: pin.trim() }); };

  return (
    <main className="page">
      <div className="wrap">
        <div className="toolbar"><b>{settings.bandName}</b><LangSwitch /></div>
        <section className="card">
          <h2 className="card-h">{concert || t("door.pageTitle")}</h2>
          {booting ? (
            <p className="note">{t("common.loading")}</p>
          ) : !token ? (
            <form className="stack" onSubmit={submitPin}>
              <p className="note">{t("door.enterPin")}</p>
              <input inputMode="numeric" autoComplete="off" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} aria-label="PIN" placeholder="••••••" />
              {err && <p className="hint err">{err}</p>}
              <button className="btn primary block" disabled={busy || pin.length !== 6}>{t("door.open")}</button>
            </form>
          ) : result ? (
            <div className="scanres">
              {result.code && <div className="res-code"><b className="mono">{result.code}</b>{result.qty ? <span className="num">{result.qty}×</span> : null}</div>}
              {result.result === "ok" && <div className="res ok"><b>{t("tk.scanPaid")}</b></div>}
              {result.result === "alreadyUsed" && <div className="res bad"><b>{t("tk.alreadyUsed")}</b></div>}
              {result.result === "unpaid" && <div className="res warn"><b>{t("door.unpaid")}</b></div>}
              {result.result === "notFound" && <div className="res bad"><b>{t("tk.scanNotFound")}</b></div>}
              {result.result === "otherTicket" && <div className="res bad"><b>{t("tk.scanOther")}</b></div>}
              <button className="btn primary block" onClick={next}>{t("tk.scanNext")}</button>
            </div>
          ) : (
            <div className="stack">
              <QrScanner key={scanKey} onScan={(text) => void check(text)} />
              {err && <p className="hint err">{err}</p>}
              <form className="stack-sm" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) void check(typed.trim()); }}>
                <label htmlFor="doorCode" className="note">{t("door.typeCode")}</label>
                <input id="doorCode" value={typed} autoCapitalize="none" autoCorrect="off" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
                <button className="btn ghost block" disabled={busy || !typed.trim()}>{t("door.check")}</button>
              </form>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
