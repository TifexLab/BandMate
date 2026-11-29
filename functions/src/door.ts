// "Door pass": a per-concert check-in link / PIN for a person with no account (e.g. the person at the entrance).
// A pass is a server-only doc `bands/{bandId}/doorPasses/{token}` (doc id = the secret link token). The holder can ONLY scan tickets of that one concert:
// the server looks the code up and marks it used, so the person never reads the code list, buyers' e-mails, sales or stock. Revocable, expires after the event.
import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { randomBytes, randomInt } from "node:crypto";

export class DoorError extends Error { constructor(public kind: "invalid" | "locked" | "gone", message: string) { super(message); } }

export interface DoorPass { ticketId: string; label: string; pin: string; createdAt: number; expiresAt: number; revoked: boolean }
const MAX_PASSES_PER_TICKET = 10;
const WRONG_PINS_BEFORE_LOCK = 8;
const LOCK_MS = 15 * 60 * 1000;

const token = () => randomBytes(16).toString("base64url"); // 22 chars, unguessable
const passRef = (db: Firestore, bandId: string, id: string) => db.doc(`bands/${bandId}/doorPasses/${id}`);

/** Staff creates a pass for one ticket. It expires the day after the event ends (end of that day in `now`'s terms: caller passes the timestamp). */
export async function createDoorPass(db: Firestore, o: { bandId: string; ticketId: string; label: string; expiresAt: number; now?: number }): Promise<{ id: string; pin: string }> {
  const now = o.now ?? Date.now();
  const col = db.collection(`bands/${o.bandId}/doorPasses`);
  const existing = await col.where("ticketId", "==", o.ticketId).get();
  if (existing.size >= MAX_PASSES_PER_TICKET) throw new DoorError("invalid", "Too many door passes for this concert. Delete one first.");
  const used = new Set(existing.docs.map((d) => d.data().pin));
  const all = await col.get(); // a PIN is looked up per band, so it must be unique among ALL its passes
  all.docs.forEach((d) => used.add(d.data().pin));
  let pin = "";
  do { pin = String(randomInt(0, 1_000_000)).padStart(6, "0"); } while (used.has(pin));
  const id = token();
  const pass: DoorPass = { ticketId: o.ticketId, label: o.label.slice(0, 40), pin, createdAt: now, expiresAt: o.expiresAt, revoked: false };
  await passRef(db, o.bandId, id).set(pass);
  return { id, pin };
}

async function loadPass(db: Firestore, bandId: string, id: string, now: number): Promise<DoorPass> {
  const s = await passRef(db, bandId, id).get();
  const p = s.data() as DoorPass | undefined;
  if (!p) throw new DoorError("invalid", "This link or PIN is not valid.");
  if (p.revoked || p.expiresAt < now) throw new DoorError("gone", "This door pass has been cancelled or has expired.");
  return p;
}

/** The holder types the PIN: returns the pass token. Too many wrong PINs lock the band's PIN entry for a while (the unguessable link is unaffected). */
export async function openDoorByPin(db: Firestore, bandId: string, pin: string, now = Date.now()): Promise<{ token: string; ticketId: string; label: string }> {
  const guard = db.doc(`bands/${bandId}/doorGuard/pin`);
  const g = (await guard.get()).data() as { fails?: number; lockedUntil?: number } | undefined;
  if (g?.lockedUntil && g.lockedUntil > now) throw new DoorError("locked", "Too many wrong PINs. Try again in a few minutes, or use the link.");
  const hit = /^\d{6}$/.test(pin) ? (await db.collection(`bands/${bandId}/doorPasses`).where("pin", "==", pin).limit(1).get()).docs[0] : undefined;
  const p = hit?.data() as DoorPass | undefined;
  if (!hit || !p || p.revoked || p.expiresAt < now) {
    const fails = (g?.lockedUntil && g.lockedUntil <= now ? 0 : g?.fails ?? 0) + 1;
    await guard.set(fails >= WRONG_PINS_BEFORE_LOCK ? { fails: 0, lockedUntil: now + LOCK_MS } : { fails, lockedUntil: 0 });
    throw new DoorError("invalid", "Wrong PIN.");
  }
  await guard.set({ fails: 0, lockedUntil: 0 });
  return { token: hit.id, ticketId: p.ticketId, label: p.label };
}

export async function doorInfo(db: Firestore, bandId: string, id: string, now = Date.now()): Promise<{ ticketId: string; label: string }> {
  const p = await loadPass(db, bandId, id, now);
  return { ticketId: p.ticketId, label: p.label };
}

export type ScanResult = { result: "ok" | "alreadyUsed" | "unpaid" | "notFound" | "otherTicket"; code?: string; qty?: number };

/** What a scanned QR (our link `…/listok/<ticketId>?k=<CODE>`) or a typed code says. */
export function parseDoorText(text: string): { ticketId: string | null; code: string } | null {
  const raw = text.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const m = /\/listok\/([^/?#]+)/.exec(u.pathname);
    const k = u.searchParams.get("k");
    return m && k ? { ticketId: decodeURIComponent(m[1]), code: k.trim() } : null;
  } catch { return { ticketId: null, code: raw }; }
}

/** Checks the code against the pass's concert and, if it is paid and not yet used today, marks it used (atomically). Never returns an e-mail or other buyer data. */
export async function doorScan(db: Firestore, o: { bandId: string; token: string; text: string; today: string; now?: number }): Promise<ScanResult> {
  const pass = await loadPass(db, o.bandId, o.token, o.now ?? Date.now());
  const p = parseDoorText(o.text);
  if (!p || !p.code) return { result: "notFound" };
  if (p.ticketId && p.ticketId !== pass.ticketId) return { result: "otherTicket" };
  const ref = db.doc(`bands/${o.bandId}/tickets/${pass.ticketId}/codes/${p.code.toLowerCase()}`);
  return db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    const d = s.data() as { code: string; qty: number; paid: boolean; usedDays?: string[] } | undefined;
    if (!d) return { result: "notFound" as const };
    if ((d.usedDays ?? []).includes(o.today)) return { result: "alreadyUsed" as const, code: d.code, qty: d.qty };
    if (!d.paid) return { result: "unpaid" as const, code: d.code, qty: d.qty };
    tx.update(ref, { usedDays: FieldValue.arrayUnion(o.today) });
    return { result: "ok" as const, code: d.code, qty: d.qty };
  });
}
