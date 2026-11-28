import { useState, type FormEvent } from "react";
import { useBand } from "../../state/band";
import { useToast } from "../../state/toast";
import { saveDoc } from "../../lib/ops";
import { errorText } from "../../lib/format";
import { useT } from "../../i18n";
import { Sheet } from "../../components/ui";

/** The concert the band is selling at: every sale made while it is set is tagged with it, so Sales shows takings per show. Lives at the top of the Sell tab. */
export default function GigBar() {
  const t = useT();
  const { band } = useBand();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="gigbar" onClick={() => setOpen(true)}>
        <span className="dot" />
        <span className="gigbar-txt">{band.gig ? <><small>{t("gig.current")}</small><b>{band.gig}</b></> : <b>{t("gig.set")}</b>}</span>
        <span className="gigbar-act">{band.gig ? t("gig.change") : t("gig.startBtn")}</span>
      </button>
      {open && <GigSheet onClose={() => setOpen(false)} />}
    </>
  );
}

function GigSheet({ onClose }: { onClose: () => void }) {
  const t = useT();
  const { band, sales } = useBand();
  const toast = useToast();
  const [gig, setGig] = useState(band.gig);
  const recent = [...new Set(sales.map((s) => s.gig).filter(Boolean))].slice(0, 6);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    saveDoc("settings/band", { gig: gig.trim() }).catch((x) => toast(errorText(x)));
    toast(gig.trim() ? t("gig.selling", { gig: gig.trim() }) : t("gig.cleared"));
    onClose();
  };
  return (
    <Sheet title={t("gig.title")} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="field">
          <label htmlFor="gName">{t("gig.where")}</label>
          <input id="gName" autoFocus value={gig} onChange={(e) => setGig(e.target.value)} placeholder={t("gig.ph")} />
          <span className="hint">{t("gig.hint")}</span>
        </div>
        {recent.length > 0 && (
          <div className="sizes">
            {recent.map((g) => (
              <button type="button" key={g} className="btn ghost sm" onClick={() => setGig(g)}>
                {g}
              </button>
            ))}
          </div>
        )}
        <button className="btn primary block">{t("gig.start")}</button>
      </form>
    </Sheet>
  );
}
