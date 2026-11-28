// The fan's shopping cart: lives only in this browser (localStorage, per band), never in the database. Nothing is reserved until a payment is verified.
import { useCallback, useEffect, useState } from "react";
import type { Pick } from "../types";

export interface CartLine {
  key: string;
  kind: "item" | "bundle";
  refId: string;
  label: string;
  detail?: string;
  price: number;
  qty: number;
  picks: Pick[];
  /** The band switched online payment on for this product (the server checks again). */
  cardPay?: boolean;
}

const storeKey = (bandId: string) => `bandmate-cart-${bandId}`;
const read = (bandId: string): CartLine[] => {
  try {
    const v = JSON.parse(localStorage.getItem(storeKey(bandId)) || "[]");
    return Array.isArray(v) ? v.filter((l) => l && typeof l.key === "string" && l.qty > 0) : [];
  } catch { return []; }
};

export function useCart(bandId: string) {
  const [lines, setLines] = useState<CartLine[]>(() => read(bandId));
  useEffect(() => { setLines(read(bandId)); }, [bandId]);
  useEffect(() => {
    try { localStorage.setItem(storeKey(bandId), JSON.stringify(lines)); } catch { /* private mode: the cart just lives until the page closes */ }
  }, [bandId, lines]);
  const add = useCallback((l: Omit<CartLine, "key" | "qty"> & { qty?: number }) => {
    const key = l.kind === "item" ? `item:${l.refId}` : `bundle:${l.refId}:${l.picks.map((p) => `${p.itemId}x${p.qty}`).sort().join(",")}`;
    setLines((cur) => {
      const ex = cur.find((x) => x.key === key);
      const q = l.qty ?? 1;
      if (ex) return cur.map((x) => (x === ex ? { ...x, qty: Math.min(10, x.qty + q) } : x));
      return [...cur, { ...l, key, qty: Math.min(10, q) }];
    });
  }, []);
  const change = useCallback((key: string, delta: number) => setLines((cur) => cur.flatMap((x) => (x.key !== key ? [x] : x.qty + delta <= 0 ? [] : [{ ...x, qty: Math.min(10, x.qty + delta) }]))), []);
  const remove = useCallback((key: string) => setLines((cur) => cur.filter((x) => x.key !== key)), []);
  const clear = useCallback(() => setLines([]), []);
  const count = lines.reduce((t, l) => t + l.qty, 0);
  const total = lines.reduce((t, l) => t + l.qty * l.price, 0);
  return { lines, add, change, remove, clear, count, total };
}
