import { useMemo, useState } from "react";
import { query, where } from "firebase/firestore";
import { bandCol } from "../lib/scope";
import { useLiveQuery } from "../lib/live";
import { useTenant } from "../state/tenant";
import { useToast } from "../state/toast";
import { useT } from "../i18n";
import { errorText } from "../lib/format";
import { doorLink, isDoorPassLive, manageDoorPass, type DoorPassDoc } from "../lib/door";
import { useQr } from "./brand";
import type { Ticket } from "../types";

const dmy = (ms: number) => new Date(ms).toLocaleDateString("sk-SK");

/** Staff: check-in links + PINs for ONE concert, for a person at the entrance who has no account. Revocable at any time. */
export default function DoorPasses({ ticket }: { ticket: Ticket }) {
  const t = useT();
  const { bandId } = useTenant();
  const toast = useToast();
  const passes = useLiveQuery<DoorPassDoc>(() => query(bandCol("doorPasses"), where("ticketId", "==", ticket.id)), `door-${bandId}-${ticket.id}`);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useMemo(() => passes.data.slice().sort((a, b) => b.createdAt - a.createdAt), [passes.data]);
  const run = (p: Promise<unknown>, done?: string) => { setBusy(true); p.then(() => done && toast(done)).catch((e) => toast(errorText(e))).finally(() => setBusy(false)); };
  return (
    <section className="card">
      <h2 className="card-h">{t("door.title")}</h2>
      <p className="note">{t("door.lead")}</p>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); run(manageDoorPass({ bandId, action: "create", ticketId: ticket.id, label: label.trim() }).then(() => setLabel("")), t("door.created")); }}>
        <input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} placeholder={t("door.labelPh")} aria-label={t("door.labelPh")} />
        <button className="btn primary block" disabled={busy}>{t("door.create")}</button>
      </form>
      {!list.length ? <p className="note">{t("door.none")}</p> : list.map((p) => <Pass key={p.id} p={p} busy={busy} run={run} bandId={bandId} />)}
    </section>
  );
}

function Pass({ p, busy, run, bandId }: { p: DoorPassDoc; busy: boolean; run: (p: Promise<unknown>, done?: string) => void; bandId: string }) {
  const t = useT();
  const toast = useToast();
  const link = doorLink(p.id);
  const qr = useQr(link);
  const live = isDoorPassLive(p);
  return (
    <div className={`tcode ${live ? "" : "used"}`}>
      <div className="tcode-main"><b>{p.label || t("door.noLabel")}</b><span className="mpill">{p.revoked ? t("door.revoked") : live ? t("door.validUntil", { date: dmy(p.expiresAt) }) : t("door.expired")}</span></div>
      {live && (
        <>
          <p className="note">{t("door.pin")}: <b className="mono big">{p.pin}</b></p>
          <input readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label={t("tk.link")} />
          {qr && <div className="qr-tile small"><img src={qr} alt={t("tk.qrAlt")} /></div>}
          <div className="actions">
            <button className="btn ghost sm" onClick={() => navigator.clipboard.writeText(link).then(() => toast(t("tk.copied"))).catch((e) => toast(errorText(e)))}>{t("tk.copyLink")}</button>
            {typeof navigator.share === "function" && <button className="btn ghost sm" onClick={() => navigator.share({ title: t("door.pageTitle"), url: link }).catch(() => {})}>{t("tk.shareBtn")}</button>}
            <button className="btn ghost sm" disabled={busy} onClick={() => run(manageDoorPass({ bandId, action: "revoke", passId: p.id }), t("door.revokedToast"))}>{t("door.revoke")}</button>
          </div>
        </>
      )}
      {!live && <div className="actions"><button className="btn ghost sm" disabled={busy} onClick={() => run(manageDoorPass({ bandId, action: "delete", passId: p.id }))}>{t("common.remove")}</button></div>}
    </div>
  );
}
