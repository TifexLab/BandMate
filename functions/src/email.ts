// Sends mail through Resend (https://resend.com). Needs the RESEND_API_KEY secret and a verified sender address.
export interface Mail { from: string; to: string; subject: string; html: string; attachments?: { filename: string; content: string }[] }
type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export async function sendMail(fetchImpl: FetchLike, apiKey: string, mail: Mail): Promise<void> {
  const res = await fetchImpl("https://api.resend.com/emails", { method: "POST", headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" }, body: JSON.stringify(mail) });
  if (!res.ok) throw new Error(`mail failed ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

/** The buyer's e-mail: short text, the PDF is attached. */
/** A short note on every receipt: the band is the seller, BandMate is only the platform (complaints/refunds go to the band). */
const sellerNote = (lang: "sk" | "en", band: string) => lang === "sk"
  ? `<p style="color:#666;font-size:12px">Predávajúcim je ${esc(band)}. Reklamácie a vrátenie peňazí rieši kapela, nie BandMate (ten zabezpečuje len technickú platformu a platbu cez Stripe).</p>`
  : `<p style="color:#666;font-size:12px">The seller is ${esc(band)}. Complaints and refunds are handled by the band, not by BandMate (which only provides the technical platform and the payment through Stripe).</p>`;

export function ticketMail(lang: "sk" | "en", o: { bandName: string; ticketName: string; dateText: string; qty: number }): { subject: string; html: string } {
  const sk = lang === "sk";
  const subject = sk ? `Tvoje lístky: ${o.ticketName}` : `Your tickets: ${o.ticketName}`;
  const html = sk
    ? `<p>Ďakujeme za nákup!</p><p><b>${esc(o.ticketName)}</b> (${esc(o.bandName)})<br>${esc(o.dateText)}<br>Počet lístkov: ${o.qty}</p><p>Lístky (každý s vlastným QR kódom) sú v prílohe vo formáte PDF. Na vstupe ukáž QR kód z PDF. Každý kód platí raz za deň.</p>${sellerNote(lang, o.bandName)}`
    : `<p>Thank you for your purchase!</p><p><b>${esc(o.ticketName)}</b> (${esc(o.bandName)})<br>${esc(o.dateText)}<br>Tickets: ${o.qty}</p><p>Your tickets (each with its own QR code) are attached as a PDF. Show the QR code at the door. Each code is valid once per day.</p>${sellerNote(lang, o.bandName)}`;
  return { subject, html };
}

/** The buyer's receipt for merch paid by card: nothing is shipped, the band hands it over (at the table). */
export function merchMail(lang: "sk" | "en", o: { bandName: string; lines: { label: string; detail?: string; qty: number }[]; totalText: string }): { subject: string; html: string } {
  const sk = lang === "sk";
  const rows = o.lines.map((l) => `<li>${l.qty}× ${esc(l.label)}${l.detail ? ` (${esc(l.detail)})` : ""}</li>`).join("");
  const subject = sk ? `Potvrdenie nákupu: ${o.bandName}` : `Your purchase: ${o.bandName}`;
  const html = sk
    ? `<p>Ďakujeme za nákup!</p><p><b>${esc(o.bandName)}</b></p><ul>${rows}</ul><p>Zaplatené kartou: ${esc(o.totalText)} (vrátane servisného poplatku).</p><p>Tovar ti odovzdá kapela osobne pri svojom stole, stačí ukázať tento e-mail.</p>${sellerNote(lang, o.bandName)}`
    : `<p>Thank you for your purchase!</p><p><b>${esc(o.bandName)}</b></p><ul>${rows}</ul><p>Paid by card: ${esc(o.totalText)} (including the service fee).</p><p>The band hands your items over in person at their table, just show this e-mail.</p>${sellerNote(lang, o.bandName)}`;
  return { subject, html };
}
