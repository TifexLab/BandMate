// Merch bought by card: after Stripe confirms the payment ONE transaction takes the pieces out of stock, records the sale and remembers the order (idempotent per Stripe session).
// Stock is only ever reduced after a VERIFIED payment (product decision). Mirrors recordSale/publicStockFields in the app (src/lib/ops.ts, src/lib/stockView.ts).
import { type Firestore } from "firebase-admin/firestore";

export interface PendingPick { itemId: string; qty: number }
/** One basket line, resolved by the server at checkout time (label/price come from the database, never from the browser). */
export interface PendingLine { kind: "item" | "bundle"; refId: string; label: string; detail?: string; price: number; qty: number; picks: PendingPick[] }
export interface MerchOrderResult { created: boolean; email: string; lines: PendingLine[]; total: number; shortage: boolean }

interface StockView { count?: boolean; low?: boolean; threshold?: number }
const publicStockFields = (qty: number, v: StockView) => ({
  soldOut: qty <= 0,
  ...(v.count ? { left: Math.max(qty, 0) } : {}),
  ...(v.low ? { low: qty > 0 && qty <= (v.threshold ?? 3) } : {}),
});

export const linesTotal = (lines: PendingLine[]) => lines.reduce((t, l) => t + l.price * l.qty, 0);
export function picksTotal(lines: PendingLine[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const l of lines) for (const p of l.picks) m[p.itemId] = (m[p.itemId] || 0) + p.qty;
  return m;
}

export async function createMerchOrder(db: Firestore, o: { bandId: string; orderId: string; email: string; lines: PendingLine[]; now?: number }): Promise<MerchOrderResult> {
  const band = db.doc(`bands/${o.bandId}`);
  const orderRef = band.collection("ticketOrders").doc(o.orderId);
  const need = picksTotal(o.lines);
  const ids = Object.keys(need);
  return db.runTransaction(async (tx) => {
    const [order, pub, stockSnaps, itemSnaps] = await Promise.all([
      tx.get(orderRef),
      tx.get(band.collection("settings").doc("public")),
      Promise.all(ids.map((id) => tx.get(band.collection("stock").doc(id)))),
      Promise.all(ids.map((id) => tx.get(band.collection("items").doc(id)))),
    ]);
    if (order.exists) {
      const d = order.data() as { email: string; shortage?: boolean };
      return { created: false, email: d.email, lines: o.lines, total: linesTotal(o.lines), shortage: !!d.shortage };
    }
    const view = (pub.data()?.stockView ?? {}) as StockView;
    let shortage = false;
    const short = new Set<string>();
    ids.forEach((id, i) => {
      const have = Number(stockSnaps[i].data()?.qty ?? 0);
      const left = Math.max(0, have - need[id]);
      if (have < need[id]) { shortage = true; short.add(id); }
      tx.set(band.collection("stock").doc(id), { qty: left }, { merge: true });
      if (itemSnaps[i].exists) tx.update(band.collection("items").doc(id), publicStockFields(left, view));
    });
    const now = o.now ?? Date.now();
    const sale = band.collection("sales").doc();
    const lines = o.lines.map((l) => {
      const flag = l.picks.some((p) => short.has(p.itemId)) ? " · stock short" : "";
      const detail = `${l.detail ?? ""}${flag}`.replace(/^ · /, "");
      return { kind: l.kind, refId: l.refId, label: l.label, ...(detail ? { detail } : {}), price: l.price, qty: l.qty, picks: l.picks };
    });
    tx.set(sale, { at: now, by: "stripe", byName: "Stripe", method: "card", gig: "", total: linesTotal(o.lines), lines, undone: false });
    tx.set(orderRef, { kind: "merch", email: o.email, saleId: sale.id, shortage, createdAt: now });
    return { created: true, email: o.email, lines: o.lines, total: linesTotal(o.lines), shortage };
  });
}
