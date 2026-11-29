// Security rules tests. Run with: npm run test:rules
// Two active bands (a = Paid plan, b = Free plan), one paused band (c), and people with different roles in each.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { addDoc, doc, getDoc, setDoc, updateDoc, getDocs, collection, collectionGroup, query, where, deleteDoc, writeBatch, increment } from "firebase/firestore";
import { ref, uploadBytes, listAll } from "firebase/storage";

let env;
const ids = {
  platform: "u-platform",
  adminA: "u-admin-a", mateA: "u-mate-a", pendA: "u-pend-a", offA: "u-off-a",
  adminB: "u-admin-b", mateB: "u-mate-b",
  both: "u-both", // band mate in A, only pending in B
  stranger: "u-stranger", // verified account with no membership anywhere
};

before(async () => {
  env = await initializeTestEnvironment({
    projectId: "demo-bandmate",
    firestore: { rules: readFileSync("firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 },
    storage: { rules: readFileSync("storage.rules", "utf8"), host: "127.0.0.1", port: 9199 },
  });
});
after(async () => env && (await env.cleanup()));

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "platformAdmins", ids.platform), { email: "ops@bandmate.app" });
    await setDoc(doc(db, "domains", "merch.band-a.com"), { bandId: "a" });
    for (const [b, status] of [["a", "active"], ["b", "active"], ["c", "paused"]]) {
      await setDoc(doc(db, "bands", b), { name: `Band ${b}`, status, ...(b === "a" ? { plan: "paid" } : {}) });
      await setDoc(doc(db, "bands", b, "settings", "usage"), { items: 2, bytes: 0, members: b === "a" ? 3 : 1 });
      await setDoc(doc(db, "bands", b, "items", "hat"), { name: "Hat", variant: "", price: 20, visible: true, soldOut: false });
      await setDoc(doc(db, "bands", b, "items", "secret"), { name: "Prototype", variant: "", price: 99, visible: false, soldOut: false });
      await setDoc(doc(db, "bands", b, "stock", "hat"), { qty: 50 });
      await setDoc(doc(db, "bands", b, "settings", "public"), { bandName: `Band ${b}` });
      await setDoc(doc(db, "bands", b, "settings", "band"), { gig: "Košice" });
      await setDoc(doc(db, "bands", b, "sales", "s1"), { total: 20, undone: false, lines: [] });
    }
    const member = (b, uid, role) => setDoc(doc(db, "bands", b, "members", uid), { email: `${uid}@x.com`, displayName: uid, role });
    await member("a", ids.adminA, "admin");
    await member("a", ids.mateA, "bandmate");
    await member("a", ids.pendA, "pending");
    await member("a", ids.offA, "disabled");
    await member("a", ids.both, "bandmate");
    await member("b", ids.adminB, "admin");
    await member("b", ids.mateB, "bandmate");
    await member("b", ids.both, "pending");
  });
});

const claims = (email, verified = true) => ({ ...(email ? { email } : {}), email_verified: verified });
const as = (who, email, verified = true) => env.authenticatedContext(who, claims(email, verified)).firestore();
const authed = (who, verified = true) => env.authenticatedContext(who, claims(undefined, verified));
const fan = () => env.unauthenticatedContext().firestore();
const usageOf = (db, b) => doc(db, "bands", b, "settings", "usage");
const addItem = (db, b, id) => {
  const w = writeBatch(db);
  w.set(doc(db, "bands", b, "items", id), { name: "Thing", variant: "", price: 12, visible: true, soldOut: false });
  w.set(usageOf(db, b), { items: increment(1) }, { merge: true });
  return w.commit();
};
const setUsage = (b, data) => env.withSecurityRulesDisabled((ctx) => setDoc(usageOf(ctx.firestore(), b), data));
const setBand = (b, data) => env.withSecurityRulesDisabled((ctx) => updateDoc(doc(ctx.firestore(), "bands", b), data));
const item = (b, id = "x") => doc(as(ids.mateA), "bands", b, "items", id);

test("fan reads one active band's visible items and settings; never stock, sales, hidden items", async () => {
  const db = fan();
  await assertSucceeds(getDoc(doc(db, "bands", "a", "items", "hat")));
  await assertSucceeds(getDocs(query(collection(db, "bands", "a", "items"), where("visible", "==", true))));
  await assertSucceeds(getDoc(doc(db, "bands", "a", "settings", "public")));
  await assertSucceeds(getDoc(doc(db, "bands", "a")));
  await assertFails(getDoc(doc(db, "bands", "a", "items", "secret")));
  await assertFails(getDocs(collection(db, "bands", "a", "items")));
  await assertFails(getDoc(doc(db, "bands", "a", "stock", "hat")));
  await assertFails(getDocs(collection(db, "bands", "a", "sales")));
  await assertFails(getDoc(doc(db, "bands", "a", "settings", "band")));
  await assertFails(setDoc(doc(db, "bands", "a", "items", "x"), { name: "X", visible: true }));
  await assertFails(getDocs(collection(db, "bands"))); // the list of bands is not public
  await assertFails(getDocs(collection(db, "domains")));
});

test("a paused band shows nothing to fans and lets its own staff do nothing", async () => {
  await assertFails(getDoc(doc(fan(), "bands", "c", "items", "hat")));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "bands", "c", "members", ids.mateA), { email: "m@x.com", displayName: "M", role: "bandmate" });
  });
  await assertFails(getDoc(doc(as(ids.mateA), "bands", "c", "stock", "hat")));
  await assertFails(setDoc(doc(as(ids.mateA), "bands", "c", "items", "x"), { name: "X", visible: true }));
  await assertSucceeds(getDoc(doc(as(ids.platform), "bands", "c", "stock", "hat"))); // operator still can
});

test("nobody joins a band on their own: only by accepting an invitation sent to their verified email", async () => {
  const db = as("u-new", "fresh@band.com");
  const m = (b) => doc(db, "bands", b, "members", "u-new");
  const mem = (over = {}) => ({ email: "fresh@band.com", displayName: "F", role: "bandmate", createdAt: 1, ...over });
  await assertFails(setDoc(m("a"), mem())); // no invitation
  await assertFails(setDoc(m("a"), mem({ role: "pending" }))); // the old self sign-up is gone
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "bands", "a", "invites", "fresh@band.com"), { email: "fresh@band.com", role: "bandmate", invitedBy: ids.adminA, createdAt: 1 }));
  await assertFails(setDoc(m("b"), mem())); // invited into A, not B
  await assertFails(setDoc(m("a"), mem({ role: "admin" }))); // only the invited role
  await assertFails(setDoc(m("a"), mem({ email: "other@band.com" })));
  await assertFails(setDoc(doc(db, "bands", "a", "members", "someone-else"), mem()));
  await assertFails(setDoc(doc(as("u-new", "fresh@band.com", false), "bands", "a", "members", "u-new"), mem())); // unverified
  const other = as("u-other", "other@band.com");
  await assertFails(getDoc(doc(other, "bands", "a", "invites", "fresh@band.com"))); // nobody else can read it
  await assertSucceeds(getDoc(doc(other, "bands", "a", "invites", "other@band.com"))); // looking up your own (empty) slot is fine
  await assertFails(getDoc(doc(db, "bands", "a", "invites", "other@band.com"))); // but never someone else's
  await assertSucceeds(getDoc(doc(db, "bands", "a", "invites", "fresh@band.com")));
  const w = writeBatch(db); // accepting = create the membership and use up the invitation
  w.set(m("a"), mem());
  w.delete(doc(db, "bands", "a", "invites", "fresh@band.com"));
  await assertSucceeds(w.commit());
  await assertSucceeds(getDoc(doc(db, "bands", "a", "stock", "hat"))); // now a band mate of A
  await assertFails(getDoc(doc(db, "bands", "b", "stock", "hat"))); // and only of A
});

test("an unverified email gets no membership and no access, whatever the role", async () => {
  const fresh = as("u-new3", "fresh3@band.com", false);
  await assertFails(setDoc(doc(fresh, "bands", "a", "members", "u-new3"), { email: "fresh3@band.com", displayName: "F", role: "pending", createdAt: 1 }));
  for (const who of [ids.adminA, ids.mateA, ids.pendA, ids.platform]) {
    const db = as(who, undefined, false);
    await assertFails(getDoc(doc(db, "bands", "a", "members", who)));
    await assertFails(getDoc(doc(db, "bands", "a", "stock", "hat")));
    await assertFails(getDocs(collection(db, "bands", "a", "sales")));
    await assertFails(setDoc(doc(db, "bands", "a", "items", "x"), { name: "X", visible: true }));
    await assertFails(updateDoc(doc(db, "bands", "a", "members", who), { displayName: "Renamed" }));
  }
  await assertSucceeds(getDoc(doc(as(ids.mateA, undefined, false), "bands", "a", "items", "hat"))); // public catalogue stays public
});

test("pending and disabled members cannot touch band data", async () => {
  for (const who of [ids.pendA, ids.offA]) {
    const db = as(who);
    await assertFails(getDoc(doc(db, "bands", "a", "stock", "hat")));
    await assertFails(getDocs(collection(db, "bands", "a", "sales")));
    await assertFails(setDoc(doc(db, "bands", "a", "items", "x"), { name: "X", visible: true }));
    await assertFails(updateDoc(doc(db, "bands", "a", "members", who), { role: "bandmate" }));
    await assertSucceeds(updateDoc(doc(db, "bands", "a", "members", who), { displayName: "Renamed" }));
  }
});

test("band mate runs their own desk but cannot manage people", async () => {
  const db = as(ids.mateA);
  const p = (...x) => doc(db, "bands", "a", ...x);
  await assertSucceeds(getDoc(p("stock", "hat")));
  await assertSucceeds(setDoc(p("stock", "hat"), { qty: 60 }));
  await assertSucceeds(addItem(db, "a", "cup")); // items are created together with the usage counter
  await assertSucceeds(updateDoc(p("items", "cup"), { price: 13 }));
  await assertSucceeds(getDocs(collection(db, "bands", "a", "items")));
  await assertSucceeds(setDoc(p("settings", "public"), { bandName: "New name" }));
  await assertSucceeds(setDoc(p("sales", "s2"), { total: 25, undone: false, lines: [] }));
  await assertSucceeds(updateDoc(p("sales", "s1"), { undone: true }));
  await assertFails(updateDoc(p("sales", "s1"), { total: 0 }));
  await assertFails(deleteDoc(p("sales", "s1")));
  await assertFails(updateDoc(p("members", ids.pendA), { role: "bandmate" }));
  await assertFails(updateDoc(p("members", ids.mateA), { role: "admin" }));
  await assertFails(setDoc(doc(db, "bands", "a"), { name: "Hijacked", status: "active" })); // cannot edit the band record
});

test("band admin approves people in their band but cannot change own role", async () => {
  const db = as(ids.adminA);
  const m = (u) => doc(db, "bands", "a", "members", u);
  await assertSucceeds(updateDoc(m(ids.pendA), { role: "bandmate" }));
  await assertSucceeds(updateDoc(m(ids.mateA), { role: "disabled" }));
  await assertFails(updateDoc(m(ids.adminA), { role: "bandmate" }));
  await assertSucceeds(deleteDoc(doc(db, "bands", "a", "sales", "s1")));
});

test("a band can never reach another band, even with a role there", async () => {
  for (const who of [ids.adminA, ids.mateA]) {
    const db = as(who);
    await assertFails(getDoc(doc(db, "bands", "b", "stock", "hat")));
    await assertFails(getDocs(collection(db, "bands", "b", "sales")));
    await assertFails(getDoc(doc(db, "bands", "b", "settings", "band")));
    await assertFails(getDocs(collection(db, "bands", "b", "members")));
    await assertFails(setDoc(doc(db, "bands", "b", "items", "x"), { name: "X", visible: true }));
    await assertFails(setDoc(doc(db, "bands", "b", "stock", "hat"), { qty: 0 }));
    await assertFails(setDoc(doc(db, "bands", "b", "settings", "public"), { bandName: "Hijacked" }));
    await assertFails(updateDoc(doc(db, "bands", "b", "members", ids.mateB), { role: "disabled" }));
    await assertFails(updateDoc(doc(db, "bands", "b", "members", ids.both), { role: "admin" }));
    await assertFails(deleteDoc(doc(db, "bands", "b", "sales", "s1")));
  }
});

test("one login in two bands has the role of each band, not the stronger one", async () => {
  const db = as(ids.both);
  await assertSucceeds(getDoc(doc(db, "bands", "a", "stock", "hat"))); // band mate in A
  await assertFails(getDoc(doc(db, "bands", "b", "stock", "hat"))); // only pending in B
  await assertFails(setDoc(doc(db, "bands", "b", "items", "x"), { name: "X", visible: true }));
  const stranger = as(ids.stranger);
  await assertFails(getDoc(doc(stranger, "bands", "a", "stock", "hat")));
  await assertFails(getDoc(doc(stranger, "bands", "a", "members", ids.mateA)));
});

test("only the BandMate operator creates bands and domains, and sees every band", async () => {
  const op = as(ids.platform);
  await assertSucceeds(setDoc(doc(op, "bands", "new-band"), { name: "New", status: "active", createdAt: 1 }));
  await assertSucceeds(setDoc(doc(op, "domains", "new.bandmate.app"), { bandId: "new-band" }));
  await assertSucceeds(getDocs(collection(op, "bands")));
  await assertSucceeds(getDocs(collection(op, "domains")));
  await assertSucceeds(getDoc(doc(op, "bands", "b", "stock", "hat")));
  await assertSucceeds(updateDoc(doc(op, "bands", "b", "members", ids.mateB), { role: "disabled" }));
  await assertSucceeds(setDoc(doc(op, "bands", "new-band", "members", "u-first-admin"), { email: "o@x.com", displayName: "O", role: "admin" }));
  for (const db of [as(ids.adminA), as(ids.mateA), as(ids.stranger), fan()]) {
    await assertFails(setDoc(doc(db, "bands", "new-band"), { name: "New", status: "active" }));
    await assertFails(setDoc(doc(db, "domains", "evil.com"), { bandId: "a" }));
    await assertFails(setDoc(doc(db, "domains", "merch.band-a.com"), { bandId: "b" })); // cannot repoint a domain
    await assertFails(setDoc(doc(db, "platformAdmins", "u-evil"), { email: "e@x.com" }));
  }
  await assertSucceeds(getDoc(doc(fan(), "domains", "merch.band-a.com"))); // looked up by fans' browsers
});

test("storage: only a band's own staff upload into that band's folder; everyone reads", async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const up = (ctx, path, type = "image/png") => uploadBytes(ref(ctx.storage(), path), png, { contentType: type });
  await assertFails(up(env.unauthenticatedContext(), "bands/a/photos/p.png"));
  await assertFails(up(authed(ids.pendA), "bands/a/photos/p.png"));
  await assertFails(up(authed(ids.mateA, false), "bands/a/photos/p.png"));
  await assertSucceeds(up(authed(ids.mateA), "bands/a/photos/p.png"));
  await assertSucceeds(up(authed(ids.mateA), "bands/a/qr/q.png"));
  await assertSucceeds(up(authed(ids.adminA), "bands/a/logo/l.png"));
  await assertFails(up(authed(ids.mateA), "bands/b/photos/p.png")); // other band's folder
  await assertFails(up(authed(ids.mateB), "bands/a/photos/p.png"));
  await assertFails(up(authed(ids.both), "bands/b/photos/p.png")); // pending in B
  await assertFails(up(authed(ids.mateA), "bands/c/photos/p.png")); // paused band
  await assertFails(up(authed(ids.mateA), "bands/a/photos/p.html", "text/html"));
  await assertFails(up(authed(ids.mateA), "bands/a/secret/x.png"));
  await assertFails(up(authed(ids.mateA), "private/x.png"));
  await assertSucceeds(up(authed(ids.platform), "bands/b/photos/p.png")); // operator
});

test("band requests: one per verified account, valid address, terms stamped by the server, operator approves", async () => {
  const { serverTimestamp } = await import("firebase/firestore");
  const req = (over = {}) => ({
    uid: "u-founder", email: "founder@x.com", displayName: "Founder", bandName: "Helloween", bandId: "helloween",
    termsVersion: "v1", termsAcceptedAt: serverTimestamp(), status: "pending", createdAt: 1, ...over,
  });
  const founder = as("u-founder", "founder@x.com");
  const mine = (db) => doc(db, "bandRequests", "u-founder");
  await assertFails(setDoc(doc(fan(), "bandRequests", "u-founder"), req())); // not signed in
  await assertFails(setDoc(mine(as("u-founder", "founder@x.com", false)), req())); // unverified email
  await assertFails(setDoc(doc(as("u-other", "o@x.com"), "bandRequests", "u-founder"), req())); // someone else's slot
  await assertFails(setDoc(mine(founder), req({ email: "other@x.com" }))); // not their email
  await assertFails(setDoc(mine(founder), req({ status: "approved" }))); // cannot approve itself
  await assertFails(setDoc(mine(founder), req({ termsAcceptedAt: 123 }))); // terms time must come from the server
  await assertFails(setDoc(mine(founder), req({ bandId: "admin" }))); // reserved
  await assertFails(setDoc(mine(founder), req({ bandId: "Bad Id" }))); // not a valid address
  await assertFails(setDoc(mine(founder), req({ bandId: "ab" }))); // too short
  await assertFails(setDoc(mine(founder), req({ bandId: "a" }))); // an existing band
  await assertFails(setDoc(mine(founder), req({ bandName: "x" }))); // name too short
  await assertFails(setDoc(mine(founder), { ...req(), role: "admin" })); // no extra fields
  await assertFails(setDoc(mine(founder), req({ plan: "paid" }))); // Paid cannot be requested yet (no online payment)
  await assertSucceeds(setDoc(mine(founder), req({ plan: "free" })));
  await assertSucceeds(setDoc(doc(as("u-founder2", "f2@x.com"), "bandRequests", "u-founder2"), req({ uid: "u-founder2", email: "f2@x.com", bandId: "second-band", domain: "merch.second.com" }))); // optional own domain
  await assertFails(setDoc(mine(founder), req({ bandName: "Changed" }))); // already filed: cannot overwrite
  await assertFails(updateDoc(mine(founder), { status: "approved" })); // cannot approve itself
  await assertSucceeds(getDoc(mine(founder))); // can read their own
  await assertFails(getDoc(doc(as("u-other", "o@x.com"), "bandRequests", "u-founder"))); // not others'
  await assertFails(getDocs(collection(founder, "bandRequests"))); // no listing
  await assertFails(getDocs(collection(as(ids.adminA), "bandRequests"))); // a band admin is not the operator
  const op = as(ids.platform);
  await assertSucceeds(getDocs(collection(op, "bandRequests")));
  await assertSucceeds(updateDoc(mine(op), { status: "approved" }));
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "bands", "helloween"), { name: "Helloween", status: "active" })); // the band now exists
  await assertFails(deleteDoc(mine(founder))); // approved and the band exists: the founder cannot withdraw it
  await assertSucceeds(deleteDoc(doc(as("u-founder2", "f2@x.com"), "bandRequests", "u-founder2"))); // a pending one can be withdrawn
});

test("'which bands am I in': a person finds only their own memberships, by their own verified email", async () => {
  const mine = (db, email) => getDocs(query(collectionGroup(db, "members"), where("email", "==", email)));
  const me = as(ids.both, "u-both@x.com");
  const res = await assertSucceeds(mine(me, "u-both@x.com"));
  assert.equal(res.size, 2); // band mate in A, pending in B
  await assertFails(mine(me, "u-admin-a@x.com")); // someone else's memberships
  await assertFails(mine(me, "u-mate-b@x.com"));
  await assertFails(mine(as(ids.both, "u-both@x.com", false), "u-both@x.com")); // unverified email
  await assertFails(mine(fan(), "u-both@x.com")); // not signed in
  await assertFails(getDocs(collectionGroup(me, "members"))); // no unfiltered listing
  await assertFails(getDocs(collectionGroup(as(ids.adminA, "u-admin-a@x.com"), "members"))); // not even a band admin
  const op = as(ids.platform, "ops@bandmate.app");
  assert.equal((await assertSucceeds(mine(op, "u-both@x.com"))).size, 2); // the operator can check anyone (is this person already in a band?)
  await assertSucceeds(getDocs(collectionGroup(op, "members")));
});

test("the BandMate operator can wipe any band; a band mate or another band's admin cannot", async () => {
  await assertFails(deleteDoc(doc(as(ids.mateA), "bands", "a"))); // a band mate cannot
  await assertFails(deleteDoc(doc(fan(), "bands", "a")));
  const op = as(ids.platform);
  const p = (...x) => doc(op, "bands", "b", ...x);
  await assertSucceeds(deleteDoc(p("sales", "s1")));
  await assertSucceeds(deleteDoc(p("items", "hat")));
  await assertSucceeds(deleteDoc(p("stock", "hat")));
  await assertSucceeds(deleteDoc(p("members", ids.mateB)));
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "bands", "b", "members", ids.platform), { email: "ops@x.com", displayName: "Ops", role: "admin", createdAt: 1 }); });
  await assertSucceeds(deleteDoc(p("members", ids.platform))); // the operator can remove even their own membership
  await assertSucceeds(deleteDoc(p("members", ids.both)));
  await assertSucceeds(deleteDoc(p("settings", "public")));
  await assertSucceeds(deleteDoc(p("settings", "band")));
  await assertSucceeds(deleteDoc(doc(op, "bands", "b")));
  await assertSucceeds(deleteDoc(doc(op, "domains", "merch.band-a.com")));
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  await env.withSecurityRulesDisabled(async (ctx) => { await uploadBytes(ref(ctx.storage(), "bands/a/photos/x.png"), png, { contentType: "image/png" }); });
  const { deleteObject } = await import("firebase/storage");
  const listing = (who) => listAll(ref(authed(who).storage(), "bands/a/photos"));
  assert.ok((await assertSucceeds(listing(ids.platform))).items.some((i) => i.name === "x.png")); // the operator can list a band's folders
  await assertSucceeds(listAll(ref(authed(ids.platform).storage(), "bands/a"))); // and the band's top folder
  const top = (who) => listAll(ref(who === null ? env.unauthenticatedContext().storage() : authed(who).storage(), "bands/a"));
  await assertSucceeds(top(ids.adminA)); // a band's own members may list their band's folder (to delete their band)
  await assertFails(top(ids.adminB)); // but not another band's
  await assertFails(top(ids.pendA));
  await assertFails(top(null)); // nor can the public
  await assertFails(deleteObject(ref(authed(ids.pendA).storage(), "bands/a/photos/x.png"))); // not staff
  await assertSucceeds(deleteObject(ref(authed(ids.platform).storage(), "bands/a/photos/x.png"))); // operator may remove pictures
});


test("plan limits: items are counted in the same batch and capped by the band's plan", async () => {
  const mateB = as(ids.mateB);
  await setUsage("b", { items: 99, bytes: 0, members: 1 }); // Free: 100 items
  await assertSucceeds(addItem(mateB, "b", "i100"));
  await assertFails(addItem(mateB, "b", "i101"));
  await assertSucceeds(deleteDoc(doc(mateB, "bands", "b", "items", "i100"))); // removing is always fine
  await setUsage("a", { items: 199, bytes: 0, members: 1 }); // Paid: 200 items
  await assertSucceeds(addItem(as(ids.mateA), "a", "i200"));
  await assertFails(addItem(as(ids.mateA), "a", "i201"));
  await setBand("b", { plan: "paid" }); // upgrading raises the limit at once
  await setUsage("b", { items: 150, bytes: 0, members: 1 });
  await assertSucceeds(addItem(mateB, "b", "i151"));
  await assertFails(addItem(as(ids.mateA), "b", "x")); // another band's staff never
});

test("usage counters: staff of that band only, only known fields, never negative", async () => {
  const u = (db, b = "a") => usageOf(db, b);
  await assertSucceeds(getDoc(u(as(ids.mateA))));
  await assertFails(getDoc(u(fan())));
  await assertFails(getDoc(u(as(ids.mateB)))); // another band
  await assertFails(getDoc(u(as(ids.pendA)))); // pending
  await assertSucceeds(setDoc(u(as(ids.mateA)), { items: 5, bytes: 10, members: 2 }));
  await assertFails(setDoc(u(as(ids.mateA)), { items: -1, bytes: 0, members: 1 }));
  await assertFails(setDoc(u(as(ids.mateA)), { items: 1, bytes: 0, members: 1, extra: 1 }));
  await assertFails(setDoc(u(as(ids.mateB), "a"), { items: 0, bytes: 0, members: 1 }));
});

test("plan and extra space can only be changed by the BandMate operator", async () => {
  for (const [db, b] of [[as(ids.adminB), "b"], [as(ids.mateB), "b"], [as(ids.adminA), "a"]]) {
    await assertFails(updateDoc(doc(db, "bands", b), { plan: "paid" }));
    await assertFails(updateDoc(doc(db, "bands", b), { extraPacks: 5 }));
  }
  const op = as(ids.platform);
  await assertSucceeds(updateDoc(doc(op, "bands", "b"), { plan: "paid", extraPacks: 2 }));
  await assertSucceeds(updateDoc(doc(op, "bands", "b"), { plan: "free", extraPacks: 0 }));
});

test("colours and logo backdrop are Paid only; name, tagline, currency and top bar are free", async () => {
  const theme = { primary: "#fff", bg: "#000", surface: "#111", text: "#eee" };
  const free = (id) => doc(as(ids.mateB), "bands", "b", "settings", id);
  await assertSucceeds(setDoc(free("public"), { bandName: "New", tagline: "Hi", currency: "€" }, { merge: true }));
  await assertSucceeds(setDoc(free("public"), { topBar: { enabled: false, email: "", links: [] } }, { merge: true }));
  await assertFails(setDoc(free("public"), { theme }, { merge: true }));
  await assertFails(setDoc(free("public"), { preset: "metal" }, { merge: true }));
  await assertFails(setDoc(free("public"), { logoUrl: "https://x/y.png", logoPath: "bands/b/logo/y.png" }, { merge: true }));
  await assertFails(setDoc(free("public"), { logoOpacity: 0.5 }, { merge: true }));
  await assertFails(setDoc(free("public"), { bandName: "Replaced", theme })); // a full overwrite is an update too
  await assertFails(deleteDoc(free("public"))); // cannot delete-and-recreate to dodge the lock
  const paid = doc(as(ids.mateA), "bands", "a", "settings", "public");
  await assertSucceeds(setDoc(paid, { theme, preset: "metal", logoOpacity: 0.5 }, { merge: true }));
  await assertFails(setDoc(doc(as(ids.mateA), "bands", "b", "settings", "public"), { bandName: "x" }, { merge: true })); // other band
  await setBand("b", { plan: "paid" }); // after an upgrade the same band can restyle
  await assertSucceeds(setDoc(free("public"), { theme }, { merge: true }));
});

test("invitations: Paid only, admin only, capped by the plan, one tap to remove someone", async () => {
  const inv = (db, b, email, over = {}) => {
    const w = writeBatch(db);
    w.set(doc(db, "bands", b, "invites", email), { email, role: "bandmate", invitedBy: "x", createdAt: 1, ...over });
    w.set(usageOf(db, b), { members: increment(1) }, { merge: true });
    return w.commit();
  };
  await setUsage("a", { items: 0, bytes: 0, members: 1 }); // Paid: 3 people
  const adminA = as(ids.adminA);
  await assertSucceeds(inv(adminA, "a", "p2@x.com"));
  await assertSucceeds(inv(adminA, "a", "p3@x.com"));
  await assertFails(inv(adminA, "a", "p4@x.com")); // 4th person
  await assertFails(inv(as(ids.mateA), "a", "q@x.com")); // not an admin
  await assertFails(inv(as(ids.adminB), "b", "q@x.com")); // Free plan: no invitations
  await assertFails(inv(adminA, "b", "q@x.com")); // another band
  await setUsage("a", { items: 0, bytes: 0, members: 1 });
  await assertFails(inv(adminA, "a", "r@x.com", { role: "admin" })); // only band mates
  await assertFails(inv(adminA, "a", "r@x.com", { extra: 1 }));
  await assertFails(inv(adminA, "a", "Upper@x.com")); // ids are lowercase
  await assertFails(setDoc(doc(adminA, "bands", "a", "invites", "s@x.com"), { email: "other@x.com", role: "bandmate", invitedBy: "x", createdAt: 1 })); // id must be the email
  await assertSucceeds(getDocs(collection(adminA, "bands", "a", "invites")));
  await assertFails(getDocs(collection(as(ids.mateA), "bands", "a", "invites")));
  await assertSucceeds(deleteDoc(doc(adminA, "bands", "a", "invites", "p2@x.com"))); // cancel an invitation
  const rm = writeBatch(adminA); // remove a member: no confirmation step, counter goes down
  rm.delete(doc(adminA, "bands", "a", "members", ids.mateA));
  rm.set(usageOf(adminA, "a"), { members: increment(-1) }, { merge: true });
  await assertSucceeds(rm.commit());
  await assertFails(deleteDoc(doc(adminA, "bands", "a", "members", ids.adminA))); // not yourself
  await assertFails(deleteDoc(doc(as(ids.mateB), "bands", "b", "members", ids.adminB)));
});

test("storage: picture space is capped by the band's allowance (usage.limitBytes), set only by the operator", async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]); // 8 bytes
  const up = (ctx, path) => uploadBytes(ref(ctx.storage(), path), png, { contentType: "image/png" });
  const MB = 1024 * 1024;
  await setUsage("b", { items: 0, bytes: 50 * MB - 8, members: 1, limitBytes: 50 * MB }); // Free: 50 MB
  await assertSucceeds(up(authed(ids.mateB), "bands/b/photos/fits.png"));
  await setUsage("b", { items: 0, bytes: 50 * MB - 7, members: 1, limitBytes: 50 * MB });
  await assertFails(up(authed(ids.mateB), "bands/b/photos/over.png"));
  await setUsage("b", { items: 0, bytes: 50 * MB - 7, members: 1, limitBytes: 200 * MB }); // +1 pack
  await assertSucceeds(up(authed(ids.mateB), "bands/b/photos/packed.png"));
  await setUsage("b", { items: 0, bytes: 200 * MB - 7, members: 1, limitBytes: 200 * MB });
  await assertFails(up(authed(ids.mateB), "bands/b/photos/over2.png"));
  await setUsage("a", { items: 0, bytes: 150 * MB - 7, members: 1, limitBytes: 150 * MB }); // Pro: 150 MB
  await assertFails(up(authed(ids.mateA), "bands/a/photos/over3.png"));
  await setUsage("a", { items: 0, bytes: 150 * MB - 8, members: 1, limitBytes: 150 * MB });
  await assertSucceeds(up(authed(ids.mateA), "bands/a/photos/fits2.png"));
  await assertSucceeds(up(authed(ids.mateA), "bands/a/qr/q.png"));
  await setUsage("a", { items: 0, bytes: 50 * MB - 7, members: 1 }); // no allowance written yet: the free 50 MB
  await assertFails(up(authed(ids.mateA), "bands/a/photos/over4.png"));
  // a band can't raise its own allowance; the operator can
  const edit = (db, b, data) => setDoc(usageOf(db, b), data, { merge: true });
  await assertFails(edit(as(ids.adminA), "a", { limitBytes: 999 * MB }));
  await assertFails(edit(as(ids.mateB), "b", { limitBytes: 999 * MB }));
  await assertSucceeds(edit(as(ids.mateA), "a", { bytes: 5 })); // other fields stay writable
  await assertSucceeds(edit(as(ids.platform), "a", { limitBytes: 150 * MB }));
  await assertSucceeds(edit(as(ids.adminA), "a", { items: 3 })); // unchanged allowance is fine
});

test("a band created before plans existed (no plan fields, usage without bytes) can still upload and add items", async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const up = (ctx, path) => uploadBytes(ref(ctx.storage(), path), png, { contentType: "image/png" });
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, "bands", "old"), { name: "Old", status: "active" }); // no plan, no extraPacks
    await setDoc(doc(db, "bands", "old", "settings", "usage"), { members: 1 }); // no bytes, no items
    await setDoc(doc(db, "bands", "old", "members", "u-old"), { email: "old@x.com", displayName: "Old", role: "admin" });
  });
  await assertSucceeds(up(authed("u-old"), "bands/old/qr/q.png"));
  await assertSucceeds(up(authed("u-old"), "bands/old/photos/p.png"));
  await assertSucceeds(addItem(as("u-old"), "old", "first"));
  await env.withSecurityRulesDisabled((ctx) => deleteDoc(doc(ctx.firestore(), "bands", "old", "settings", "usage"))); // and with no usage record at all
  await assertSucceeds(up(authed("u-old"), "bands/old/qr/q2.png"));
  await assertSucceeds(addItem(as("u-old"), "old", "second"));
});

test("a band's admin can delete their own band, but only in one step and never someone else's", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), "bandRequests", ids.adminA), { uid: ids.adminA, email: `${ids.adminA}@x.com`, bandId: "a", bandName: "Band a", status: "approved", termsVersion: "v1", createdAt: 1 });
  });
  const admin = as(ids.adminA, `${ids.adminA}@x.com`);
  const p = (...x) => doc(admin, "bands", "a", ...x);
  // other people cannot
  await assertFails(deleteDoc(doc(as(ids.mateA), "bands", "a")));
  await assertFails(deleteDoc(doc(as(ids.adminB), "bands", "a"))); // another band's admin
  await assertFails(deleteDoc(doc(admin, "bands", "b"))); // not their band
  await assertFails(deleteDoc(doc(fan(), "bands", "a")));
  // the locked pieces cannot be removed on their own (that would dodge the Free plan's design lock or the one-band rule)
  await assertFails(deleteDoc(p("settings", "public")));
  await assertFails(deleteDoc(p("settings", "usage")));
  await assertFails(deleteDoc(p("members", ids.adminA))); // own membership alone
  await assertFails(deleteDoc(doc(admin, "bandRequests", ids.adminA))); // an approved request while the band still exists
  // storage: the band's own members may list their folders, nobody else
  const list = (ctx, path) => listAll(ref(ctx.storage(), path));
  await assertSucceeds(list(authed(ids.adminA), "bands/a/photos"));
  await assertSucceeds(list(authed(ids.mateA), "bands/a"));
  await assertFails(list(authed(ids.adminB), "bands/a"));
  await assertFails(list(env.unauthenticatedContext(), "bands/a"));
  await assertFails(list(authed(ids.pendA), "bands/a")); // pending is not a member
  // the whole thing, in the order the app does it
  await assertSucceeds(deleteDoc(p("sales", "s1")));
  await assertSucceeds(deleteDoc(p("items", "hat")));
  await assertSucceeds(deleteDoc(p("items", "secret")));
  await assertSucceeds(deleteDoc(p("stock", "hat")));
  for (const u of [ids.mateA, ids.pendA, ids.offA, ids.both]) await assertSucceeds(deleteDoc(p("members", u)));
  const w = writeBatch(admin);
  for (const id of ["public", "band", "usage"]) w.delete(p("settings", id));
  w.delete(p("members", ids.adminA));
  w.delete(doc(admin, "bandRequests", ids.adminA));
  w.delete(doc(admin, "bands", "a"));
  await assertSucceeds(w.commit());
  // and it is really gone: the former admin can no longer reach anything, and can file a new request
  await assertFails(getDoc(doc(admin, "bands", "a", "stock", "hat")));
  await assertFails(setDoc(doc(admin, "bands", "a", "items", "x"), { name: "X", visible: true }));
  const { serverTimestamp } = await import("firebase/firestore");
  await assertSucceeds(setDoc(doc(admin, "bandRequests", ids.adminA), { uid: ids.adminA, email: `${ids.adminA}@x.com`, displayName: "A", bandName: "Band A2", bandId: "band-a-two", termsVersion: "v1", termsAcceptedAt: serverTimestamp(), status: "pending", createdAt: 2, plan: "free" }));
  // band b is untouched
  await assertSucceeds(getDoc(doc(as(ids.adminB), "bands", "b", "stock", "hat")));
});

test("directory: anyone reads it; only that band's own admin (or the operator) lists or unlists it, nothing else", async () => {
  const entry = { name: "Band a", logoUrl: null, updatedAt: 1 };
  await assertSucceeds(setDoc(doc(as(ids.adminA), "directory", "a"), entry));
  await assertSucceeds(getDocs(collection(fan(), "directory")));
  await assertSucceeds(getDoc(doc(fan(), "directory", "a")));
  await assertFails(setDoc(doc(as(ids.mateA), "directory", "a"), entry)); // band mate is not admin
  await assertFails(setDoc(doc(as(ids.adminB), "directory", "a"), entry)); // other band's admin
  await assertFails(setDoc(doc(as(ids.stranger), "directory", "a"), entry));
  await assertFails(setDoc(doc(fan(), "directory", "a"), entry));
  await assertFails(setDoc(doc(as(ids.adminA), "directory", "a"), { ...entry, status: "x" })); // no extra fields
  await assertFails(setDoc(doc(as(ids.adminA), "directory", "a"), { ...entry, name: "" }));
  await assertFails(setDoc(doc(as(ids.adminA), "directory", "c"), entry)); // not their band
  await assertFails(deleteDoc(doc(as(ids.adminB), "directory", "a")));
  await assertSucceeds(deleteDoc(doc(as(ids.adminA), "directory", "a")));
  await assertSucceeds(setDoc(doc(as(ids.platform), "directory", "b"), { ...entry, name: "Band b" }));
});

test("rates: anyone reads the exchange rates, nobody (not even staff or the operator) writes them from a browser", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "rates", "latest"), { base: "EUR", date: "2026-11-27", rates: { EUR: 1, HUF: 400 }, updatedAt: 1 }); });
  await assertSucceeds(getDoc(doc(fan(), "rates", "latest")));
  await assertFails(setDoc(doc(as(ids.adminA), "rates", "latest"), { base: "EUR", rates: { HUF: 1 } }));
  await assertFails(setDoc(doc(as(ids.platform), "rates", "latest"), { base: "EUR", rates: { HUF: 1 } }));
  await assertFails(setDoc(doc(fan(), "rates", "latest"), { base: "EUR", rates: { HUF: 1 } }));
});

test("door passes: band staff read them (to show the link and PIN), nobody writes them from a browser, fans and other bands see nothing", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => { await setDoc(doc(ctx.firestore(), "bands", "a", "doorPasses", "tok1234567890"), { ticketId: "gig", label: "Vstup", pin: "123456", createdAt: 1, expiresAt: 9e12, revoked: false }); });
  const ref = (db) => doc(db, "bands", "a", "doorPasses", "tok1234567890");
  await assertSucceeds(getDoc(ref(as(ids.mateA))));
  await assertSucceeds(getDoc(ref(as(ids.adminA))));
  await assertFails(getDoc(ref(fan())));
  await assertFails(getDoc(ref(as(ids.adminB)))); // another band's admin
  await assertFails(getDoc(ref(as(ids.stranger))));
  await assertFails(setDoc(ref(as(ids.adminA)), { ticketId: "gig", pin: "000000", revoked: false }));
  await assertFails(updateDoc(ref(as(ids.adminA)), { revoked: true }));
  await assertFails(deleteDoc(ref(as(ids.adminA))));
  await assertFails(setDoc(doc(fan(), "bands", "a", "doorPasses", "x"), { pin: "1" }));
});

test("tickets: fans read visible events and create unused payment codes only; staff run them; no cross-band", async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    for (const b of ["a", "b", "c"]) {
      await setDoc(doc(db, "bands", b, "tickets", "gig"), { name: "Gig", visible: true, prefix: "Band-may5", paidCount: 0, price: 10, endDate: "2099-01-01" });
      await setDoc(doc(db, "bands", b, "tickets", "hidden"), { name: "Secret", visible: false, prefix: "Sec-may5", paidCount: 0, price: 10, endDate: "2099-01-01" });
    }
  });
  const code = (id, over = {}) => ({ code: id.replace(/^band-may5/, "Band-may5"), qty: 2, createdAt: Date.now(), paid: false, usedDays: [], ...over });
  const c = (db, b, t, id) => doc(db, "bands", b, "tickets", t, "codes", id);
  const f = fan();
  await assertSucceeds(getDoc(doc(f, "bands", "a", "tickets", "gig")));
  await assertFails(getDoc(doc(f, "bands", "a", "tickets", "hidden")));
  await assertFails(setDoc(doc(f, "bands", "a", "tickets", "x"), { name: "X", visible: true }));
  await assertFails(updateDoc(doc(f, "bands", "a", "tickets", "gig"), { paidCount: 99 }));
  // a fan creates a valid code
  await assertSucceeds(setDoc(c(f, "a", "gig", "band-may5-abc123"), code("band-may5-abc123")));
  // ...but never one that is already paid / used / oversized / wrong prefix / has extra fields / is for a hidden event / a paused band
  await assertFails(setDoc(c(f, "a", "gig", "band-may5-aaa111"), code("band-may5-aaa111", { paid: true })));
  await assertFails(setDoc(c(f, "a", "gig", "band-may5-aaa222"), code("band-may5-aaa222", { usedDays: ["2030-01-01"] })));
  await assertFails(setDoc(c(f, "a", "gig", "band-may5-aaa333"), code("band-may5-aaa333", { qty: 21 })));
  await assertFails(setDoc(c(f, "a", "gig", "band-may5-aaa444"), code("band-may5-aaa444", { qty: 0 })));
  await assertFails(setDoc(c(f, "a", "gig", "other-xyz789"), { ...code("other-xyz789"), code: "Other-xyz789" }));
  await assertFails(setDoc(c(f, "a", "gig", "band-may5-aaa555"), { ...code("band-may5-aaa555"), saleId: "s1" }));
  await assertFails(setDoc(c(f, "a", "gig", "band-may5-aaa666"), { ...code("band-may5-aaa666"), code: "Band-may5-OTHER" }));
  await assertFails(setDoc(c(f, "a", "hidden", "sec-may5-abc123"), { ...code("x"), code: "Sec-may5-abc123" }));
  await assertFails(setDoc(c(f, "c", "gig", "band-may5-abc123"), code("band-may5-abc123")));
  // a fan cannot read, list, change or delete codes (so no one can read or take over someone else's)
  await assertFails(getDoc(c(f, "a", "gig", "band-may5-abc123")));
  await assertFails(getDocs(collection(f, "bands", "a", "tickets", "gig", "codes")));
  await assertFails(setDoc(c(f, "a", "gig", "band-may5-abc123"), code("band-may5-abc123"))); // collision = overwrite = refused
  await assertFails(updateDoc(c(f, "a", "gig", "band-may5-abc123"), { paid: true }));
  await assertFails(deleteDoc(c(f, "a", "gig", "band-may5-abc123")));
  // band staff run their own tickets
  const mate = as(ids.mateA);
  await assertSucceeds(getDoc(c(mate, "a", "gig", "band-may5-abc123")));
  await assertSucceeds(updateDoc(c(mate, "a", "gig", "band-may5-abc123"), { paid: true, usedDays: ["2030-01-01"] }));
  await assertSucceeds(updateDoc(doc(mate, "bands", "a", "tickets", "gig"), { paidCount: 2 }));
  await assertSucceeds(setDoc(doc(mate, "bands", "a", "tickets", "new"), { name: "New", visible: true, prefix: "N-1" }));
  await assertSucceeds(deleteDoc(c(mate, "a", "gig", "band-may5-abc123")));
  // never another band's tickets
  await assertFails(setDoc(doc(mate, "bands", "b", "tickets", "x"), { name: "X", visible: true }));
  await assertFails(getDocs(collection(mate, "bands", "b", "tickets", "gig", "codes")));
  await assertFails(deleteDoc(doc(mate, "bands", "b", "tickets", "gig")));
});

test("support messages: any verified account writes as itself; only the operator reads, changes or deletes", async () => {
  const msg = (uid, email, over = {}) => ({ uid, email, name: "N", bandId: "a", bandName: "Band a", message: "Hello", createdAt: Date.now(), status: "new", ...over });
  const a = as(ids.mateA, "u-mate-a@x.com");
  await assertSucceeds(addDoc(collection(a, "supportMessages"), msg(ids.mateA, "u-mate-a@x.com")));
  await assertFails(addDoc(collection(a, "supportMessages"), msg(ids.adminA, "u-mate-a@x.com"))); // not as someone else
  await assertFails(addDoc(collection(a, "supportMessages"), msg(ids.mateA, "other@x.com"))); // not with another email
  await assertFails(addDoc(collection(a, "supportMessages"), msg(ids.mateA, "u-mate-a@x.com", { message: "" })));
  await assertFails(addDoc(collection(a, "supportMessages"), msg(ids.mateA, "u-mate-a@x.com", { message: "x".repeat(2001) })));
  await assertFails(addDoc(collection(a, "supportMessages"), msg(ids.mateA, "u-mate-a@x.com", { status: "done" })));
  await assertFails(addDoc(collection(a, "supportMessages"), { ...msg(ids.mateA, "u-mate-a@x.com"), extra: 1 }));
  await assertFails(addDoc(collection(fan(), "supportMessages"), msg(ids.mateA, "u-mate-a@x.com"))); // signed in only
  await assertFails(addDoc(collection(as(ids.stranger, "s@x.com", false), "supportMessages"), msg(ids.stranger, "s@x.com"))); // verified only
  await assertFails(getDocs(collection(a, "supportMessages"))); // the sender cannot read them back
  const op = as(ids.platform, "ops@bandmate.app");
  const snap = await assertSucceeds(getDocs(collection(op, "supportMessages")));
  assert.equal(snap.size, 1);
  await assertSucceeds(updateDoc(doc(op, "supportMessages", snap.docs[0].id), { status: "done" }));
  await assertFails(updateDoc(doc(a, "supportMessages", snap.docs[0].id), { status: "new" }));
  await assertFails(deleteDoc(doc(a, "supportMessages", snap.docs[0].id)));
  await assertSucceeds(deleteDoc(doc(op, "supportMessages", snap.docs[0].id)));
});

test("settings/payments: staff read it, nobody writes it from a browser (only the server does), fans and other bands see nothing", async () => {
  await env.withSecurityRulesDisabled((ctx) => setDoc(doc(ctx.firestore(), "bands", "a", "settings", "payments"), { stripeAccountId: "acct_1", chargesEnabled: true, payoutsEnabled: true }));
  const p = (db, b = "a") => doc(db, "bands", b, "settings", "payments");
  await assertSucceeds(getDoc(p(as(ids.mateA))));
  await assertSucceeds(getDoc(p(as(ids.adminA))));
  await assertFails(getDoc(p(fan())));
  await assertFails(getDoc(p(as(ids.mateB), "a"))); // another band's staff
  for (const who of [ids.mateA, ids.adminA, ids.platform]) {
    await assertFails(setDoc(p(as(who)), { chargesEnabled: true }));
    await assertFails(updateDoc(p(as(who)), { stripeAccountId: "acct_evil" }));
  }
});
