import { useEffect, useRef, useState, type ReactNode } from "react";
import { removeImage, uploadImage } from "../lib/images";
import { errorText } from "../lib/format";
import { LimitError } from "../lib/planState";
import { cleanPayUrl, hostOf } from "../lib/qrdecode";
import { CARD_CHECKOUT_ENABLED } from "../lib/plans";
import { serviceFeeCents, totalChargeCents } from "../lib/fees";
import { money } from "../lib/format";
import { LimitNote } from "./plans";
import { useT } from "../i18n";
import type { Photo } from "../types";

export const Icon = {
  undo: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3" />
    </svg>
  ),
  x: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  ),
  edit: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 20h4L19 9l-4-4L4 16z" />
    </svg>
  ),
  eyeOff: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 4.5 10 6-.4.7-1.4 2-2.8 3.3M6.3 7.6C4.4 8.9 2.9 10.8 2 12c1 1.5 5 6 10 6 1.4 0 2.7-.3 3.9-.9" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
    </svg>
  ),
};

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const t = useT();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    document.body.classList.add("locked");
    return () => {
      document.removeEventListener("keydown", k);
      document.body.classList.remove("locked");
    };
  }, [onClose]);
  // On a phone the on-screen keyboard covers the bottom of the (fixed) sheet, and with it the field being typed in. The visual viewport knows how much
  // of the layout viewport the keyboard hides, so lift the sheet by that much (CSS variable --kb on the scrim) and keep the focused field in view.
  const scrim = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const update = () => {
      const kb = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      scrim.current?.style.setProperty("--kb", `${kb > 80 ? kb : 0}px`); // small differences are browser bars, not a keyboard
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    return () => { vv.removeEventListener("resize", update); vv.removeEventListener("scroll", update); };
  }, []);
  const keepInView = (e: React.FocusEvent) => {
    const el = e.target as HTMLElement;
    if (!/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName)) return;
    window.setTimeout(() => el.scrollIntoView({ block: "center", behavior: "smooth" }), 320); // after the keyboard has finished opening
  };
  return (
    <div className="scrim" ref={scrim} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title} onFocus={keepInView}>
        <div className="grab" />
        <div className="sheet-h">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label={t("common.close")}>
            {Icon.x}
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** What a fan sees after tapping a product: how to pay (bank link, QR, card later), in the app's own style. */
/** Card payment inside the fan's payment sheet (merch): `unit` = price of one piece, `extra` = e.g. the size pickers of a bundle, `fixedQty` = no quantity choice. */
export interface CardPay { note?: string; unit: number; cur: string; ready?: boolean; fixedQty?: boolean; extra?: ReactNode; onPay: (qty: number) => Promise<void> }

export function QrPopup({ src, title, sub, payUrl, cardPay, card, alt, code, codeMail, codeQr, onClose }: { src: string | null; title: string; sub?: string; payUrl?: string | null; cardPay?: boolean; card?: CardPay; alt?: ReactNode; code?: string | null; codeMail?: string; codeQr?: string; onClose: () => void }) {
  const t = useT();
  const [qty, setQty] = useState(1);
  const [cardBusy, setCardBusy] = useState(false);
  const [cardErr, setCardErr] = useState("");
  const base = card ? Math.round(card.unit * 100) * (card.fixedQty ? 1 : qty) : 0;
  const link = payUrl ? cleanPayUrl(payUrl) : "";
  const canPayHere = !!(link || src || cardPay);
  return (
    <Sheet title={title} onClose={onClose}>
      {sub && <p className="qr-sub">{sub}</p>}
      {alt}
      {canPayHere ? (
        <>
          <div className="payopts">
            {link && (
              <div className="payopt">
                <a className="btn primary block" href={link} target="_blank" rel="noopener noreferrer">{t("qr.payBank")}</a>
                <span className="hint center">{t("qr.opens", { host: hostOf(link) })}</span>
              </div>
            )}
            {src && (
              <div className="payopt">
                <span className="label">{link ? t("qr.orScan") : t("qr.scanTitle")}</span>
                <div className="qr-tile">
                  <img src={src} alt={t("qr.alt", { title })} />
                </div>
                {!link && <span className="hint">{t("qr.onPhoneSave")}</span>}
              </div>
            )}
            {cardPay && (
              <div className="payopt">
                {card && CARD_CHECKOUT_ENABLED && (
                  <>
                    {card.extra}
                    {!card.fixedQty && (
                      <label className="field">
                        <span className="label">{t("qr.cardQty")}</span>
                        <select value={qty} onChange={(e) => setQty(Number(e.target.value))}>
                          {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
                        </select>
                      </label>
                    )}
                    <span className="hint">{t("qr.cardTotal", { total: money(totalChargeCents(base) / 100, card.cur), fee: money(serviceFeeCents(base) / 100, card.cur) })}</span>
                    {card.note && <p className="hint">{card.note}</p>}
                    {cardErr && <p className="hint err">{cardErr}</p>}
                  </>
                )}
                <button type="button" className="btn ghost block" disabled={!CARD_CHECKOUT_ENABLED || (!!card && (cardBusy || card.ready === false))}
                  onClick={() => { if (!card) return; setCardBusy(true); setCardErr(""); card.onPay(card.fixedQty ? 1 : qty).catch((e) => { setCardErr(`${t("fan.cardFailed")} (${(e as Error)?.message || ""})`); setCardBusy(false); }); }}>
                  {t("qr.card")}{!CARD_CHECKOUT_ENABLED && <span className="soon"> · {t("plan.soon")}</span>}
                </button>
              </div>
            )}
          </div>
          {code && (
            <div className="paycode">
              <span className="label">{t("tk.yourCode")}</span>
              <b className="mono">{code}</b>
              <p className="note">{t("tk.codeInstr")}</p>
              {codeQr && <><div className="qr-tile small"><img src={codeQr} alt={t("tk.codeQrAlt")} /></div><p className="hint">{t("tk.codeQrHint")}</p></>}
              <div className="actions">
                <button type="button" className="btn ghost sm" onClick={() => navigator.clipboard?.writeText(code)}>{t("tk.copyCode")}</button>
                {codeMail && <a className="btn ghost sm" href={codeMail}>{t("tk.mailCode")}</a>}
              </div>
              <p className="hint">{t("tk.screenshot")}</p>
            </div>
          )}
          {!code && <p className="notice">{t("qr.verifyAtTable")}</p>}
        </>
      ) : (
        <p className="note">{t("qr.payAtTable")}</p>
      )}
      <button className="btn ghost block" onClick={onClose}>{t("common.close")}</button>
    </Sheet>
  );
}

/** "How can customers pay?" for one product or bundle: QR picture, bank link, card (Stripe). With none chosen the product can't be
 *  paid for in the app, only at the band's table. */
export function PaySection({ idPrefix, qrUrl, onQr, payUrl, onPayUrl, cardPay, onCardPay, qrHint }: {
  idPrefix: string;
  qrUrl: string | null;
  onQr: (v: { url: string; path: string; qrText?: string } | null) => void;
  payUrl: string;
  onPayUrl: (v: string) => void;
  cardPay: boolean;
  onCardPay: (v: boolean) => void;
  qrHint?: string;
}) {
  const t = useT();
  const methods = [qrUrl && t("pay.qrName"), cleanPayUrl(payUrl) && t("pay.linkName"), cardPay && t("pay.cardName")].filter(Boolean) as string[];
  return (
    <fieldset className="paysec">
      <legend>{t("pay.title")}</legend>
      <ImageField
        label={t("item.qr")}
        folder="qr"
        url={qrUrl}
        hint={qrHint}
        onChange={(v) => {
          onQr(v);
          if (v?.qrText && cleanPayUrl(v.qrText) && !payUrl.trim()) onPayUrl(cleanPayUrl(v.qrText)!);
        }}
      />
      <PayLinkField id={`${idPrefix}Pay`} value={payUrl} onChange={onPayUrl} />
      <Toggle id={`${idPrefix}Card`} checked={cardPay} onChange={onCardPay} label={t("pay.stripe")} hint={t("pay.cardHint")} />
      <p className={methods.length ? "paysum" : "paysum none"}>{methods.length ? t("pay.summary", { list: methods.join(", ") }) : t("pay.none")}</p>
    </fieldset>
  );
}

/** Optional payment link next to the QR picture (item and bundle forms). */
export function PayLinkField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const t = useT();
  const bad = value.trim() !== "" && cleanPayUrl(value) === null;
  return (
    <div className="field">
      <label htmlFor={id}>{t("item.payUrl")}</label>
      <input id={id} type="url" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} placeholder="https://" />
      {bad ? <span className="hint err">{t("item.payUrlBad")}</span> : <span className="hint">{t("item.payUrlHint")}</span>}
    </div>
  );
}

/** Full-screen white QR so a fan's phone camera can read it under stage lights. */
export function QrFull({ src, title, sub, onClose }: { src: string | null; title: string; sub?: string; onClose: () => void }) {
  const t = useT();
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    let lock: WakeLockSentinel | null = null;
    navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
    return () => {
      document.removeEventListener("keydown", k);
      lock?.release().catch(() => {});
    };
  }, [onClose]);
  return (
    <button className="qrfull" onClick={onClose} aria-label={t("qr.closeAria")}>
      <span className="qrfull-title">{title}</span>
      {sub && <span className="qrfull-sub">{sub}</span>}
      {src ? (
        <img src={src} alt={t("qr.alt", { title })} />
      ) : (
        <span className="qrfull-none">{t("qr.payAtTable")}</span>
      )}
      <span className="qrfull-hint">{src ? t("qr.scan") : ""}</span>
      <span className="qrfull-close">{t("qr.tapClose")}</span>
    </button>
  );
}

export function ImageField({
  label,
  hint,
  url,
  folder,
  onChange,
  wide,
}: {
  label: string;
  hint?: string;
  url: string | null;
  folder: "qr" | "logo";
  onChange: (v: { url: string; path: string; qrText?: string } | null) => void;
  wide?: boolean;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [limit, setLimit] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="imgfield">
        <div className={`prev ${wide ? "wide" : ""} ${folder === "qr" ? "qr" : ""}`}>
          {busy ? t("img.uploading") : url ? <img src={url} alt="" /> : t("img.none")}
        </div>
        <div className="stack-sm">
          <label className="btn ghost sm filebtn">
            {url ? t("img.replace") : t("img.upload")}
            <input
              ref={input}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              disabled={busy}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setBusy(true);
                setErr("");
                try {
                  onChange(await uploadImage(f, folder));
                } catch (x) {
                  setErr(errorText(x));
                  setLimit(x instanceof LimitError);
                } finally {
                  setBusy(false);
                  if (input.current) input.current.value = "";
                }
              }}
            />
          </label>
          {url && !busy && (
            <button type="button" className="btn ghost sm" onClick={() => onChange(null)}>
              {t("common.remove")}
            </button>
          )}
        </div>
      </div>
      {err ? limit ? <LimitNote text={err} /> : <span className="hint err">{err}</span> : hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export function Toggle({ id, checked, onChange, label, hint }: { id: string; checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="toggle" htmlFor={id}>
      <span>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      <input id={id} type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

/** Button that needs a second tap within 4 s, for deletes. */
export function ConfirmButton({ children, confirmText, onConfirm, className = "btn danger block" }: { children: ReactNode; confirmText: string; onConfirm: () => void; className?: string }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);
  return (
    <button type="button" className={`${className} ${armed ? "arm" : ""}`} onClick={() => (armed ? onConfirm() : setArmed(true))}>
      {armed ? confirmText : children}
    </button>
  );
}

/** Deletes the data this browser keeps for the app's database (Firestore's offline cache). The login and the language stay.
 *  A stuck or damaged cache on one device is the usual reason an app sits on "loading" forever there. */
async function clearSavedData() {
  try {
    const dbs = (await indexedDB.databases?.()) ?? [];
    await Promise.race([
      Promise.all(dbs.filter((d) => d.name && d.name.startsWith("firestore/")).map((d) => new Promise<void>((res) => {
        const r = indexedDB.deleteDatabase(d.name!);
        r.onsuccess = r.onerror = r.onblocked = () => res();
      }))),
      new Promise((res) => setTimeout(res, 2000)),
    ]);
  } catch {
    /* nothing to clear, or not allowed: reloading is still worth a try */
  }
  window.location.reload();
}

/** "Opening…" with a safety net: if it takes more than a few seconds, say so and offer a reload and a reset of this device's saved data. */
export function Loading({ text }: { text?: string }) {
  const t = useT();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 12000);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="empty">
      <h3>{text ?? t("common.loading")}</h3>
      {slow && (
        <div className="stack-sm slowload">
          <p className="note">{t("loading.slow")}</p>
          <button className="btn primary" onClick={() => window.location.reload()}>{t("loading.reload")}</button>
          <button className="btn ghost" onClick={clearSavedData}>{t("loading.reset")}</button>
        </div>
      )}
    </div>
  );
}


/** Several product photos: add, remove, and pick which one is shown first. */
export function PhotosField({
  label,
  hint,
  photos,
  onChange,
  max = 6,
}: {
  label: string;
  hint?: string;
  photos: Photo[];
  onChange: (v: Photo[]) => void;
  max?: number;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [limit, setLimit] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const room = max - photos.length;
  // Pictures uploaded in this editing session and removed again before saving would otherwise stay in
  // Storage, counting against the band's space for nothing.
  const fresh = useRef(new Set<string>());

  const add = async (files: File[]) => {
    setBusy(true);
    setErr("");
    const added: Photo[] = [];
    try {
      for (const f of files.slice(0, Math.max(0, room))) added.push(await uploadImage(f, "photos"));
      if (files.length > room) setErr(t("photos.limit", { max, n: Math.max(0, room) }));
    } catch (x) {
      setErr(errorText(x));
      setLimit(x instanceof LimitError);
    } finally {
      added.forEach((a) => fresh.current.add(a.path));
      if (added.length) onChange([...photos, ...added]);
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="field">
      <span className="label">{label}</span>
      <div className="photos">
        {photos.map((p, i) => (
          <div className="ph" key={p.url}>
            <img src={p.url} alt="" />
            <button type="button" className="ph-x" onClick={() => {
              if (fresh.current.delete(p.path)) removeImage(p.path);
              onChange(photos.filter((_, j) => j !== i));
            }} aria-label={t("photos.removeAria", { n: i + 1 })}>
              {Icon.x}
            </button>
            {i === 0 ? (
              <span className="ph-main">{t("photos.main")}</span>
            ) : (
              <button type="button" className="ph-make" onClick={() => onChange([p, ...photos.filter((_, j) => j !== i)])}>
                {t("photos.makeMain")}
              </button>
            )}
          </div>
        ))}
        {room > 0 && (
          <label className={`ph add filebtn ${busy ? "busy" : ""}`}>
            <span>{busy ? t("img.uploading") : t("photos.add")}</span>
            <input
              ref={input}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif"
              disabled={busy}
              onChange={(e) => {
                const f = Array.from(e.target.files || []);
                if (f.length) add(f);
              }}
            />
          </label>
        )}
      </div>
      {err ? limit ? <LimitNote text={err} /> : <span className="hint err">{err}</span> : hint && <span className="hint">{hint}</span>}
    </div>
  );
}

/** Swipeable photo strip (CSS scroll-snap) with dots, like a shop page. */
export function PhotoCarousel({ photos, alt, onOpen }: { photos: Photo[]; alt: string; onOpen?: (index: number) => void }) {
  const t = useT();
  const [i, setI] = useState(0);
  const track = useRef<HTMLDivElement>(null);
  const go = (d: number) => {
    const t = track.current;
    if (t) t.scrollBy({ left: d * t.clientWidth, behavior: "smooth" });
  };
  return (
    <div className="carousel">
      <div className="car-track" ref={track} onScroll={(e) => setI(Math.round(e.currentTarget.scrollLeft / (e.currentTarget.clientWidth || 1)))}>
        {photos.map((p, n) => (
          <button type="button" key={p.url} className="car-slide" onClick={() => onOpen?.(n)} aria-label={t("photos.slideAria", { alt, i: n + 1, total: photos.length })}>
            <img src={p.url} alt="" loading={n === 0 ? "eager" : "lazy"} draggable={false} />
          </button>
        ))}
      </div>
      {photos.length > 1 && (
        <>
          <button type="button" className="car-arrow prev" onClick={() => go(-1)} aria-label={t("photos.prev")} hidden={i === 0}>‹</button>
          <button type="button" className="car-arrow next" onClick={() => go(1)} aria-label={t("photos.next")} hidden={i >= photos.length - 1}>›</button>
          <div className="car-dots" aria-hidden="true">
            {photos.map((_, n) => <i key={n} className={n === i ? "on" : ""} />)}
          </div>
        </>
      )}
    </div>
  );
}

/** Full-screen photo viewer: swipe between photos, tap the cross or press Esc to close. */
export function PhotoViewer({ photos, start, title, onClose }: { photos: Photo[]; start: number; title: string; onClose: () => void }) {
  const t = useT();
  const track = useRef<HTMLDivElement>(null);
  const [i, setI] = useState(start);
  useEffect(() => {
    const t = track.current;
    if (t) t.scrollLeft = start * t.clientWidth;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    document.body.classList.add("locked");
    return () => {
      document.removeEventListener("keydown", k);
      document.body.classList.remove("locked");
    };
  }, [start, onClose]);
  return (
    <div className="viewer" role="dialog" aria-label={title}>
      <div className="viewer-bar">
        <span>{title}{photos.length > 1 ? ` · ${i + 1}/${photos.length}` : ""}</span>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t("common.close")}>{Icon.x}</button>
      </div>
      <div className="viewer-track" ref={track} onScroll={(e) => setI(Math.round(e.currentTarget.scrollLeft / (e.currentTarget.clientWidth || 1)))}>
        {photos.map((p) => (
          <div className="viewer-slide" key={p.url} onClick={onClose}>
            <img src={p.url} alt="" />
          </div>
        ))}
      </div>
    </div>
  );
}
