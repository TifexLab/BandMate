// Door passes: a check-in link / PIN for ONE concert for a person with no account (see functions/src/door.ts). All calls go through the server.
import { getFunctions, httpsCallable } from "firebase/functions";
import { app } from "../firebase";
import { getBase } from "./scope";

const functions = () => getFunctions(app, "europe-west1");

export interface DoorPassDoc { id: string; ticketId: string; label: string; pin: string; createdAt: number; expiresAt: number; revoked: boolean }
export type DoorScanResult = { result: "ok" | "alreadyUsed" | "unpaid" | "notFound" | "otherTicket"; code?: string; qty?: number };

/** The link the door person opens: <band address>/vstup?k=<secret token>. */
export const doorLink = (token: string) => `${window.location.origin}${getBase()}/vstup?k=${encodeURIComponent(token)}`;
export const isDoorPassLive = (p: DoorPassDoc, now = Date.now()) => !p.revoked && p.expiresAt >= now;

type Manage = { bandId: string; action: "create"; ticketId: string; label: string } | { bandId: string; action: "revoke" | "delete"; passId: string };
export async function manageDoorPass(o: Manage): Promise<{ id?: string; pin?: string }> {
  const r = await httpsCallable<Manage, { id?: string; pin?: string }>(functions(), "manageDoorPass")(o);
  return r.data;
}
export async function doorOpen(o: { bandId: string; token?: string; pin?: string }): Promise<{ token: string; label: string; ticketName: string }> {
  return (await httpsCallable<typeof o, { token: string; label: string; ticketName: string }>(functions(), "doorOpen")(o)).data;
}
export async function doorScanCall(o: { bandId: string; token: string; text: string }): Promise<DoorScanResult> {
  return (await httpsCallable<typeof o, DoorScanResult>(functions(), "doorScanCall")(o)).data;
}
