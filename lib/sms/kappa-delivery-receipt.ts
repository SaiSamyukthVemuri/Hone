import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { isLedgerMessageId, isProviderMessageSid } from "./delivery-ledger";

const DOMAIN = "hone.kappa-delivery-receipt.v1:";

function mac(body: string): string | null {
  const key = process.env.APPOINTMENT_SIGNING_SECRET;
  return key ? createHmac("sha256", key).update(DOMAIN + body).digest("base64url") : null;
}

// Security: the ledger is unreadable to the app, so the send hands back a signed, studio-bound receipt.
export function sealDeliveryReceipt(studioId: string, text: { ledgerId: string | null; messageSid: string }): string | undefined {
  const body = `${studioId}.${text.ledgerId}.${text.messageSid}`;
  const signature = text.ledgerId ? mac(body) : null;
  return signature ? `${body}.${signature}` : undefined;
}

export function openDeliveryReceipt(receipt: unknown, studioId: string): { ledgerId: string; messageSid: string } | null {
  if (typeof receipt !== "string") return null;
  const [owner, ledgerId, messageSid, signature, extra] = receipt.split(".");
  const expected = mac(`${owner}.${ledgerId}.${messageSid}`);
  if (!expected || !signature || extra !== undefined || owner !== studioId) return null;
  const given = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null;
  return isLedgerMessageId(ledgerId) && isProviderMessageSid(messageSid) ? { ledgerId, messageSid } : null;
}
