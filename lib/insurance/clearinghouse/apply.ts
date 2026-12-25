import { createHash } from "node:crypto";

import type { Claim } from "../claims";
import type { ClaimPacket, EligibilityAnswer, InsurerEvent } from "./types";

export type Command = { name: "insurance_claim_act" | "insurance_record_payment"; args: Record<string, unknown> };

// Constraint: the same outside message always makes the same request id, so a repeat changes nothing.
export function requestIdFor(service: string, eventId: string): string {
  const h = createHash("sha256").update(`${service}:${eventId}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export const packetOf = (c: Claim, requestId: string): ClaimPacket => ({ requestId, claim: c.id, number: c.number, version: c.version, replaces: c.replaces_id, charge: c.charge_minor, currency: c.money_currency, lines: c.lines, snapshot: c.snapshot });

type Head = Pick<Claim, "id" | "revision" | "money_currency">;
// Constraint: an outside message only ever becomes a command a person could give, checked by the same rules.
export function commandFor(service: string, studioId: string, claim: Head, e: InsurerEvent, x: { simulated: boolean; livemode: boolean }): Command | { refused: string } {
  if (e.claim !== claim.id) return { refused: "This message is about another claim." };
  const id = requestIdFor(service, e.id), mark = x.simulated ? { simulated: true } : {};
  if (e.type === "paid") {
    if (e.currency !== claim.money_currency) return { refused: "This payment is in another currency." };
    return { name: "insurance_record_payment", args: { p_studio_id: studioId, p_claim_id: claim.id, p_id: id, p_livemode: x.livemode, p_data: { paid_minor: e.paid, written_off_minor: e.writtenOff, reference: e.reference, on: e.on, ...(e.client === null ? {} : { client_minor: e.client }), ...mark } } };
  }
  return { name: "insurance_claim_act", args: { p_studio_id: studioId, p_claim_id: claim.id, p_revision: claim.revision, p_action: e.type, p_request_id: id, p_data: { ...("reason" in e ? { reason: e.reason } : {}), ...mark } } };
}

// Constraint: no answer is recorded as no answer, never as active or inactive.
export function checkFrom(service: string, a: EligibilityAnswer): { result: string; treatment: string; details: Record<string, string> } {
  if (a.kind === "unavailable") return { result: "unavailable", treatment: "not_stated", details: { source: service } };
  return { result: a.active ? "verified" : "inactive", treatment: a.treatment, details: { source: service, reference: a.reference } };
}
