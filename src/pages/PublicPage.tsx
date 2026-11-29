import { useEffect, useMemo, useState } from "react";
import { Link } from "../lib/nav";
import { query, where } from "firebase/firestore";
import { bandCol } from "../lib/scope";
import { useLiveQuery } from "../lib/live";
import { gkey, groupItems, itemLabel, money, priceTag, sizeRank } from "../lib/format";
import { startMerchCheckout } from "../lib/stripe";
import { useCart } from "../lib/cart";
import AltPrice from "../components/AltPrice";
import { serviceFeeCents, totalChargeCents } from "../lib/fees";
import { useSettings } from "../state/settings";
import { useAuth, isStaff } from "../state/auth";
import { useTenant } from "../state/tenant";
import { useT, currentLang } from "../i18n";
import LangSwitch from "../components/LangSwitch";
import { LogoBackdrop, TopBar } from "../components/brand";
import { Loading, PhotoCarousel, PhotoViewer, QrPopup, Sheet, type CardPay } from "../components/ui";
import { isEnded } from "../lib/tickets";
import type { Bundle, Item, Photo, Ticket } from "../types";

/** What fans see: products, prices and payment QR codes. Never stock counts. */
export default function PublicPage() {
  const t = useT();
  /** What the band chose to show about stock for one item: exact pieces and/or a "last pieces" hint. */
  const stockNote = (it: Item) => (typeof it.left === "number" ? t("fan.left", { n: it.left }) : it.low ? t("fan.lastPieces") : "");
  const { settings, ready } = useSettings();
  const { profile } = useAuth();
  const { bandId } = useTenant();
  const items = useLiveQuery<Item>(() => query(bandCol("items"), where("visible", "==", true)), `pub-items-${bandId}`);
  const bundles = useLiveQuery<Bundle>(() => query(bandCol("bundles"), where("visible", "==", true)), `pub-bundles-${bandId}`);
  const tickets = useLiveQuery<Ticket>(() => query(bandCol("tickets"), where("visible", "==", true)), `pub-tickets-${bandId}`);
  const upcomingTickets = tickets.data.filter((x) => !isEnded(x)).sort((a, b) => a.startDate.localeCompare(b.startDate));
  const [qr, setQr] = useState<{ src: string | null; title: string; sub: string; price: number; payUrl?: string | null; cardPay?: boolean; item?: Item; bundle?: Bundle } | null>(null);
  const [picked, setPicked] = useState<(string | null)[]>([]);
  /** After tapping a product: first "add to cart or pay now", then (pay now) the payment options. */
  const [stage, setStage] = useState<"choice" | "pay">("choice");
  const [cartOpen, setCartOpen] = useState(false);
  const cart = useCart(bandId);
  const [cartBusy, setCartBusy] = useState(false);
  const [cartErr, setCartErr] = useState("");
  const cardOk = !settings.onlineOff && cart.lines.length > 0 && cart.lines.every((l) => l.cardPay);
  const payCart = () => {
    setCartBusy(true);
    setCartErr("");
    startMerchCheckout({ bandId, lines: cart.lines.map((l) => ({ kind: l.kind, refId: l.refId, qty: l.qty, picks: l.kind === "bundle" ? l.picks : undefined })), lang: currentLang() })
      .then((url) => { window.location.href = url; })
      .catch((e) => { setCartErr(`${t("fan.cardFailed")} (${(e as Error)?.message || ""})`); setCartBusy(false); });
  };
  const paid = typeof window !== "undefined" && new URLSearchParams(window.location.search).get("paid") === "1";
  useEffect(() => { if (paid) cart.clear(); // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paid]);
  const [viewer, setViewer] = useState<{ photos: Photo[]; start: number; title: string } | null>(null);
  const cur = settings.currency;
  // The server marks online payment unavailable (paused / disconnected): fans simply don't get that option.
  const itemRows = settings.onlineOff ? items.data.map((i) => ({ ...i, cardPay: false })) : items.data;
  const groups = groupItems(itemRows);
  const bundleList = (settings.onlineOff ? bundles.data.map((b) => ({ ...b, cardPay: false })) : bundles.data).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

  const open = (title: string, price: number, src: string | null, payUrl?: string | null, cardPay?: boolean, what?: { item?: Item; bundle?: Bundle }) => {
    setQr({ src, title, sub: money(price, cur), price, payUrl, cardPay, ...what });
    setPicked([]);
    setStage("choice");
  };

  // A bundle bought by card: one size choice for every piece of every part.
  const slots = useMemo(() => {
    const b = qr?.bundle;
    if (!b) return [];
    const out: { name: string; options: Item[] }[] = [];
    b.parts.forEach((p) => {
      const options = itemRows.filter((i) => gkey(i.name) === gkey(p.name) && !i.soldOut).sort((a, c) => sizeRank(a.variant) - sizeRank(c.variant));
      for (let k = 0; k < (p.qty || 1); k++) out.push({ name: p.name, options });
    });
    return out;
  }, [qr?.bundle, itemRows]);
  const chosen = slots.map((s, i) => picked[i] ?? (s.options.length === 1 ? s.options[0].id : null));
  const cardFor = (): CardPay | undefined => {
    if (!qr?.cardPay) return undefined;
    const lang = currentLang();
    if (qr.item) {
      const it = qr.item;
      return { note: t("pterms.sellerNote", { band: settings.bandName || bandId }), unit: it.price, cur, onPay: async (qty) => { window.location.href = await startMerchCheckout({ bandId, lines: [{ kind: "item", refId: it.id, qty }], lang }); } };
    }
    if (qr.bundle) {
      const b = qr.bundle;
      return {
        note: t("pterms.sellerNote", { band: settings.bandName || bandId }), unit: b.price, cur, fixedQty: true, ready: slots.length > 0 && chosen.every(Boolean),
        extra: (
          <>
            {slots.map((s, i) => (
              <label className="field" key={i}>
                <span className="label">{s.name}</span>
                <select value={chosen[i] ?? ""} onChange={(e) => setPicked(() => { const n = chosen.slice(); n[i] = e.target.value || null; return n; })}>
                  <option value="">{t("fan.chooseSize")}</option>
                  {s.options.map((o) => <option key={o.id} value={o.id}>{o.variant || t("common.oneSize")}</option>)}
                </select>
              </label>
            ))}
          </>
        ),
        onPay: async () => {
          const m: Record<string, number> = {};
          chosen.forEach((id) => id && (m[id] = (m[id] || 0) + 1));
          window.location.href = await startMerchCheckout({ bandId, lines: [{ kind: "bundle", refId: b.id, qty: 1, picks: Object.entries(m).map(([itemId, qty]) => ({ itemId, qty })) }], lang });
        },
      };
    }
    return undefined;
  };

  const addToCart = () => {
    if (!qr) return;
    if (qr.item) cart.add({ kind: "item", refId: qr.item.id, label: itemLabel(qr.item), price: qr.item.price, cardPay: !!qr.item.cardPay, picks: [{ itemId: qr.item.id, qty: 1 }] });
    else if (qr.bundle) {
      const m: Record<string, number> = {};
      chosen.forEach((id) => id && (m[id] = (m[id] || 0) + 1));
      const detail = Object.entries(m).map(([id, n]) => { const it = itemRows.find((x) => x.id === id); return `${n > 1 ? n + "× " : ""}${itemLabel(it)}`; }).join(", ");
      cart.add({ kind: "bundle", refId: qr.bundle.id, label: qr.bundle.name, detail, price: qr.bundle.price, cardPay: !!qr.bundle.cardPay, picks: Object.entries(m).map(([itemId, qty]) => ({ itemId, qty })) });
    }
    setQr(null);
  };

  return (
    <>
      <LogoBackdrop settings={settings} />
      <TopBar settings={settings} />
      <header className="hero">
        <div className="hero-in">
          {settings.logoInHeader && settings.logoUrl && <img className="hero-logo" src={settings.logoUrl} alt="" />}
          <div className="hero-txt">
            <h1>{settings.bandName || (ready ? "Merch" : "")}</h1>
            {settings.tagline && <p>{settings.tagline}</p>}
          </div>
          <div className="hero-side">
            <div className="hero-row">
              <LangSwitch />
              <button className="cart-ic" onClick={() => setCartOpen(true)} aria-label={t("fan.cartTitle")}>
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="20" r="1.4" /><circle cx="18" cy="20" r="1.4" /><path d="M2 3h3l2.6 12.2a1 1 0 0 0 1 .8h8.8a1 1 0 0 0 1-.8L20 7H6" /></svg>
                {cart.count > 0 && <span className="cart-badge num">{cart.count}</span>}
              </button>
            </div>
            {upcomingTickets.length > 0 && <Link className="concert-cell" to="/listky">{t("tk.concerts")} →</Link>}
          </div>
        </div>
      </header>
      <main className="page">
        <div className="wrap">
          {paid && <p className="notice">{t("fan.paidThanks")}</p>}
          {!items.ready ? (
            <Loading text={t("fan.loading")} />
          ) : !groups.length && !bundleList.length ? (
            <div className="empty">
              <h3>{t("fan.comingTitle")}</h3>
              <p>{t("fan.comingText")}</p>
            </div>
          ) : (
            <>
              <div className="grid">
                {groups.map((g) => {
                  const single = g.items.length === 1 && !g.items[0].variant;
                  const allOut = g.items.every((i) => i.soldOut);
                  const photos = g.items.find((i) => i.images?.length)?.images ?? [];
                  return (
                    <article key={g.key} className={`tile ${photos.length ? "photo" : ""} ${allOut ? "dim" : ""}`}>
                      {photos.length > 0 && <PhotoCarousel photos={photos} alt={g.name} onOpen={(start) => setViewer({ photos, start, title: g.name })} />}
                      <div className="tile-top">
                        <h3>{g.name}</h3>
                        <span className="tag">{priceTag(g.items, cur)}</span>
                      </div>
                      <AltPrice amount={Math.min(...g.items.map((i) => Number(i.price) || 0))} plus={new Set(g.items.map((i) => Number(i.price) || 0)).size > 1} />
                      {single ? (
                        <>
                        {!g.items[0].soldOut && stockNote(g.items[0]) && <span className={`stocknote ${g.items[0].low ? "low" : ""}`}>{stockNote(g.items[0])}</span>}
                        <button className="btn primary block" disabled={g.items[0].soldOut} onClick={() => open(g.name, g.items[0].price, g.items[0].qrUrl, g.items[0].payUrl, g.items[0].cardPay, { item: g.items[0] })}>
                          {g.items[0].soldOut ? t("fan.soldOut") : g.items[0].qrUrl || g.items[0].payUrl || g.items[0].cardPay ? t("fan.showQr") : t("fan.buyAtTable")}
                        </button>
                        </>
                      ) : (
                        <>
                          <div className="sizes">
                            {g.items.map((it) => (
                              <button
                                key={it.id}
                                className="chip"
                                disabled={it.soldOut}
                                onClick={() => open(itemLabel(it), it.price, it.qrUrl, it.payUrl, it.cardPay, { item: it })}
                                aria-label={it.soldOut ? t("fan.itemSoldOutAria", { label: itemLabel(it) }) : itemLabel(it)}
                              >
                                <b>{it.variant || t("common.oneSize")}</b>
                                <small>{it.soldOut ? t("fan.soldOut") : money(it.price, cur)}</small>
                                {!it.soldOut && stockNote(it) && <small className={`stocknote ${it.low ? "low" : ""}`}>{stockNote(it)}</small>}
                              </button>
                            ))}
                          </div>
                          <span className="note">{t("fan.tapSize")}</span>
                        </>
                      )}
                    </article>
                  );
                })}
              </div>
              {bundleList.length > 0 && (
                <>
                  <h2 className="sec">{t("fan.bundles")}</h2>
                  <div className="grid">
                    {bundleList.map((b) => (
                      <article key={b.id} className={`tile bundle ${b.images?.length ? "photo" : ""}`}>
                        {!!b.images?.length && <PhotoCarousel photos={b.images} alt={b.name} onOpen={(start) => setViewer({ photos: b.images!, start, title: b.name })} />}
                        <div className="tile-top">
                          <div>
                            <h3>{b.name}</h3>
                            <div className="sub">{b.parts.map((p) => `${p.qty > 1 ? p.qty + "× " : ""}${p.name}`).join(" + ")}</div>
                          </div>
                          <span className="tag">{money(b.price, cur)}</span>
                        </div>
                        <AltPrice amount={b.price} />
                        <button className="btn primary block" onClick={() => open(b.name, b.price, b.qrUrl, b.payUrl, b.cardPay, { bundle: b })}>
                          {b.qrUrl || b.payUrl || b.cardPay ? t("fan.showQr") : t("fan.buyAtTable")}
                        </button>
                      </article>
                    ))}
                  </div>
                </>
              )}
            </>
          )}
          <footer className="foot">
            {profile && isStaff(profile.role) ? <Link to="/band">{t("fan.openDesk")}</Link> : <Link to="/login">{t("fan.bandLogin")}</Link>}
          </footer>
        </div>
      </main>
      {cartOpen && (
        <Sheet title={t("fan.cartTitle")} onClose={() => setCartOpen(false)}>
          {cart.lines.length === 0 ? <p className="note">{t("fan.cartEmpty")}</p> : (
            <>
              {cart.lines.map((l) => (
                <div className="pick" key={l.key}>
                  <h4>{l.label}</h4>
                  {l.detail && <div className="sub">{l.detail}</div>}
                  <div className="actions">
                    <button className="btn ghost sm" onClick={() => cart.change(l.key, -1)} aria-label="−">−</button>
                    <b className="num">{l.qty}</b>
                    <button className="btn ghost sm" onClick={() => cart.change(l.key, 1)} aria-label="+">+</button>
                    <span className="num">{money(l.price * l.qty, cur)}</span>
                    <button className="btn ghost sm" onClick={() => cart.remove(l.key)}>{t("fan.cartRemove")}</button>
                  </div>
                </div>
              ))}
              <p className="qr-sub">{t("fan.cartTotal", { total: money(cart.total, cur) })}</p>
              {cardOk ? (
                <>
                  <span className="hint">{t("fan.cartFee", { total: money(totalChargeCents(Math.round(cart.total * 100)) / 100, cur), fee: money(serviceFeeCents(Math.round(cart.total * 100)) / 100, cur) })}</span>
                  <p className="hint">{t("pterms.sellerNote", { band: settings.bandName || bandId })}</p>
                  {cartErr && <p className="hint err">{cartErr}</p>}
                  <button className="btn primary block" disabled={cartBusy} onClick={payCart}>{t("qr.card")}</button>
                </>
              ) : (
                <p className="notice">{t("fan.cartNoOnline")}</p>
              )}
            </>
          )}
          <button className="btn ghost block" onClick={() => setCartOpen(false)}>{t("fan.cartContinue")}</button>
        </Sheet>
      )}
      {viewer && <PhotoViewer photos={viewer.photos} start={viewer.start} title={viewer.title} onClose={() => setViewer(null)} />}
      {qr && stage === "choice" && (
        <Sheet title={qr.title} onClose={() => setQr(null)}>
          <p className="qr-sub">{qr.sub}</p>
          <AltPrice amount={qr.price} />
          {qr.bundle && slots.some((s) => s.options.length > 1) && (
            <div className="payopt">
              <span className="hint">{t("fan.chooseSizes")}</span>
              {slots.map((s, i) => (
                <label className="field" key={i}>
                  <span className="label">{s.name}</span>
                  <select value={chosen[i] ?? ""} onChange={(e) => setPicked(() => { const n = chosen.slice(); n[i] = e.target.value || null; return n; })}>
                    <option value="">{t("fan.chooseSize")}</option>
                    {s.options.map((o) => <option key={o.id} value={o.id}>{o.variant || t("common.oneSize")}</option>)}
                  </select>
                </label>
              ))}
            </div>
          )}
          <div className="payopts">
            <button className="btn primary block" disabled={!!qr.bundle && (slots.length === 0 || !chosen.every(Boolean))} onClick={addToCart}>{t("fan.addToCart")}</button>
            <button className="btn ghost block" onClick={() => setStage("pay")}>{t("fan.payNow")}</button>
          </div>
        </Sheet>
      )}
      {qr && stage === "pay" && <QrPopup src={qr.src} title={qr.title} sub={qr.sub} payUrl={qr.payUrl} cardPay={qr.cardPay} card={cardFor()} alt={<AltPrice amount={qr.price} note />} onClose={() => setQr(null)} />}
    </>
  );
}
