import type { ClaimSnapshot, ClaimLine } from "../claims";
import type { TreatmentAnswer } from "../words";

// Constraint: Hone speaks these shapes only. A real service gets an adapter that turns its own messages into them.
export type EligibilityQuestion = { requestId: string; payerCode: string | null; memberId: string | null; birthDate: string | null; on: string };
export type EligibilityAnswer =
  | { kind: "answered"; active: boolean; treatment: TreatmentAnswer; reference: string }
  | { kind: "unavailable"; retry: boolean };

export type ClaimPacket = { requestId: string; claim: string; number: number; version: number; replaces: string | null; charge: number; currency: "cad" | "usd"; lines: ClaimLine[]; snapshot: ClaimSnapshot };
export type Receipt = { kind: "accepted"; reference: string } | { kind: "refused"; reason: string } | { kind: "unavailable"; retry: boolean };

export type InsurerEvent = { id: string; claim: string } & (
  | { type: "pending" }
  | { type: "rejected"; reason: string }
  | { type: "denied"; reason: string }
  | { type: "paid"; reference: string; on: string; paid: number; writtenOff: number; client: number | null; currency: "cad" | "usd" }
);

export interface Clearinghouse {
  readonly name: string;
  readonly simulated: boolean;
  checkEligibility(q: EligibilityQuestion): Promise<EligibilityAnswer>;
  submitClaim(p: ClaimPacket): Promise<Receipt>;
  eventsFor(claim: string, p: ClaimPacket): Promise<InsurerEvent[]>;
}
