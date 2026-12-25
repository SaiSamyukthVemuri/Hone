import { createHash } from "node:crypto";

import type { ClaimPacket, Clearinghouse, InsurerEvent } from "./types";

// Constraint: nothing here opens a connection. The made-up member number picks the answer.
export const SIMULATED_MEMBERS = {
  "SIM-PAID": "The insurer pays 75%, writes off 10%, and the client owes the rest.",
  "SIM-PART": "The insurer pays half and says nothing about the rest.",
  "SIM-DENIED": "The insurer denies the claim. A corrected claim is paid.",
  "SIM-REJECTED": "The claim is rejected before the insurer sees it. A corrected claim is paid.",
  "SIM-EXTRA": "The insurer pays $50 more than the charge.",
  "SIM-TWICE": "The same payment notice arrives twice.",
  "SIM-DOWN": "The service doesn't answer.",
} as const;
type Member = keyof typeof SIMULATED_MEMBERS;

const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const share = (cents: number, pct: number) => Math.round((cents * pct) / 100);

function eventsOf(member: Member, p: ClaimPacket): InsurerEvent[] {
  const id = (what: string) => digest(`${p.claim}:${p.version}:${what}`).slice(0, 32);
  const paid = (amount: number, writtenOff: number, client: number | null): InsurerEvent =>
    ({ type: "paid", id: id("paid"), claim: p.claim, reference: `SIM-${id("paid").slice(0, 8).toUpperCase()}`, on: p.snapshot.visit.on, paid: amount, writtenOff, client, currency: p.currency });
  const pending: InsurerEvent = { type: "pending", id: id("pending"), claim: p.claim };
  const usual = [pending, paid(share(p.charge, 75), share(p.charge, 10), p.charge - share(p.charge, 75) - share(p.charge, 10))];
  switch (member) {
    case "SIM-PART": return [pending, paid(share(p.charge, 50), 0, null)];
    case "SIM-DENIED": return p.version > 1 ? usual : [pending, { type: "denied", id: id("denied"), claim: p.claim, reason: "Simulated: more information is needed." }];
    case "SIM-REJECTED": return p.version > 1 ? usual : [{ type: "rejected", id: id("rejected"), claim: p.claim, reason: "Simulated: the member number wasn't recognized." }];
    case "SIM-EXTRA": return [pending, paid(p.charge + 5000, 0, null)];
    case "SIM-TWICE": return [...usual, usual[1]];
    case "SIM-DOWN": return [];
    default: return usual;
  }
}
const memberOf = (id: string | null | undefined): Member | null => (id && id in SIMULATED_MEMBERS ? (id as Member) : null);

export const simulatedClearinghouse: Clearinghouse = {
  name: "Simulated insurer",
  simulated: true,
  async checkEligibility(q) {
    const m = memberOf(q.memberId);
    if (m === null || m === "SIM-DOWN") return { kind: "unavailable", retry: m !== null };
    return { kind: "answered", active: m !== "SIM-REJECTED", treatment: m === "SIM-PAID" || m === "SIM-TWICE" ? "covered" : "not_stated", reference: `SIM-${digest(q.requestId).slice(0, 8).toUpperCase()}` };
  },
  async submitClaim(p) {
    const m = memberOf(p.snapshot.insurance.member_id);
    if (m === null) return { kind: "refused", reason: "Only made-up SIM member numbers work here." };
    return m === "SIM-DOWN" ? { kind: "unavailable", retry: true } : { kind: "accepted", reference: `SIM-${digest(p.requestId).slice(0, 8).toUpperCase()}` };
  },
  async eventsFor(_claim, p) {
    const m = memberOf(p.snapshot.insurance.member_id);
    return m === null ? [] : eventsOf(m, p);
  },
};
