import type { TextField } from "./words";

export type ClaimStatus = "draft" | "ready" | "submitted" | "pending" | "rejected" | "denied" | "answered" | "closed" | "corrected";
export type ClaimLine = { code?: string; text?: string; units?: string };
export type ClaimSnapshot = {
  visit: { on: string; starts: string; ends: string; service: string | null; service_id: string | null };
  chart: { minutes: number | null; areas: string[] | null; done: boolean | null } | null;
  client: { name: string; birth_date: string | null; address: string | null; phone: string | null };
  payer: { name: string } & Record<string, string>;
  insurance: Record<string, string | null>;
  diagnoses: { code?: string; text?: string; by?: string; on?: string }[];
  approval: { number: string | null; starts_on: string | null; ends_on: string | null } | null;
  practice: Record<string, string>;
  practitioner: Record<string, string>;
  country: "US" | "CA";
};
export type Claim = {
  id: string; appointment_id: string; client_id: string; case_id: string; payer_id: string; number: number; version: number; root_id: string; replaces_id: string | null; status: ClaimStatus; service_on: string;
  practitioner_id: string | null; lines: ClaimLine[]; charge_minor: number; expected_minor: number | null; client_minor: number | null; money_currency: "cad" | "usd"; snapshot: ClaimSnapshot; missing: string[];
  submitted_on: string | null; submitted_by: string | null; reference: string | null; reason: string | null; batch_id: string | null; revision: number;
};
export type InsurancePayment = {
  id: string; claim_id: string; root_id: string; appointment_id: string; reference: string; received_on: string; paid_minor: number; posted_minor: number; credit_minor: number; written_off_minor: number;
  recorded_at: string; reversed_at: string | null; reverse_reason: string | null; credit_reviewed_at: string | null; credit_note: string | null;
};
export type ClaimEvent = { id: number; claim_id: string; action: string; status: string; detail: Record<string, unknown>; source: "manual" | "simulated"; actor_id: string; created_at: string };

// Constraint: a null total means nothing was billed or recorded yet.
export type VisitMoney = { total: number | null; received: number; open: number };

export type VisitSplit = { charge: number; client: number; insurer: number; writtenOff: number; credit: number; open: number; clientOwes: number; waiting: number; unassigned: number };

const real = (p: InsurancePayment) => p.reversed_at === null;
const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const WAITS: readonly ClaimStatus[] = ["draft", "ready", "submitted", "pending", "rejected"];

// Constraint: an open amount is the client's only once every claim is answered and says so.
export function splitVisit(claims: readonly Claim[], payments: readonly InsurancePayment[], money: VisitMoney): VisitSplit {
  const live = claims.filter((c) => c.status !== "corrected");
  const kept = payments.filter(real);
  const insurer = sum(kept.map((p) => p.posted_minor));
  const writtenOff = sum(kept.map((p) => p.written_off_minor));
  const client = Math.max(0, money.received - insurer);
  const total = money.total ?? Math.max(0, ...live.map((c) => c.charge_minor));
  const open = money.total === null ? Math.max(0, total - money.received) : money.open;
  const waits = live.length === 0 || live.some((c) => WAITS.includes(c.status));
  const shares = waits ? [] : live.filter((c) => c.client_minor !== null).map((c) => c.client_minor as number);
  const clientOwes = shares.length === 0 ? 0 : Math.min(open, Math.max(0, Math.min(...shares) - client));
  return {
    charge: total + writtenOff, client, insurer, writtenOff, credit: sum(kept.filter((p) => p.credit_reviewed_at === null).map((p) => p.credit_minor)), open, clientOwes,
    waiting: waits ? open - clientOwes : 0, unassigned: waits ? 0 : open - clientOwes,
  };
}

export type ClaimGroup = "you" | "waiting" | "done";
export function claimGroup(c: Pick<Claim, "status"> & { split: Pick<VisitSplit, "credit" | "unassigned"> }, selfPay: boolean): ClaimGroup {
  if (c.split.credit > 0) return "you";
  if (c.status === "submitted" || c.status === "pending") return "waiting";
  if (c.status === "closed" && selfPay) return "done";
  if (c.status === "closed" || c.status === "answered") return c.split.unassigned > 0 ? "you" : "done";
  return "you";
}

// Constraint: parts is null when it could not be read, and the money then still has no owner.
export const closedToSelfPay = (c: Pick<Claim, "status" | "appointment_id">, parts: ReadonlyMap<string, unknown> | null) => c.status === "closed" && parts !== null && !parts.has(c.appointment_id);

// Constraint: self-pay makes the rest the client's, so it moves from nobody to the client.
export function restToClient<T extends Pick<Claim, "status" | "appointment_id"> & { split: VisitSplit }>(c: T, parts: ReadonlyMap<string, unknown> | null): T {
  return closedToSelfPay(c, parts) ? { ...c, split: { ...c.split, clientOwes: c.split.clientOwes + c.split.unassigned, unassigned: 0 } } : c;
}
export const withoutOwner = (claims: readonly (Pick<Claim, "status" | "appointment_id"> & { split: VisitSplit })[]) => claims.filter((c) => c.status === "closed" && c.split.unassigned > 0).map((c) => c.appointment_id);

export type ClaimLabel = "Draft" | "Missing information" | "Ready to submit" | "Submitted externally" | "Resubmitted" | "Pending" | "Rejected" | "Denied" | "Partially paid" | "Paid" | "Closed" | "Corrected";
export type Tone = "neutral" | "success" | "warning" | "danger";
export function claimLabel(c: Pick<Claim, "status" | "missing" | "version">, split: Pick<VisitSplit, "open">): { word: ClaimLabel; tone: Tone } {
  switch (c.status) {
    case "draft": return c.missing.length > 0 ? { word: "Missing information", tone: "warning" } : { word: "Draft", tone: "neutral" };
    case "ready": return { word: "Ready to submit", tone: "neutral" };
    case "submitted": return { word: c.version > 1 ? "Resubmitted" : "Submitted externally", tone: "neutral" };
    case "pending": return { word: "Pending", tone: "neutral" };
    case "rejected": return { word: "Rejected", tone: "danger" };
    case "denied": return { word: "Denied", tone: "danger" };
    case "answered": return split.open > 0 ? { word: "Partially paid", tone: "warning" } : { word: "Paid", tone: "success" };
    case "closed": return { word: "Closed", tone: "neutral" };
    case "corrected": return { word: "Corrected", tone: "neutral" };
  }
}

export const MISSING: Record<string, { text: string; at: "chart" | "insurance" | "client" | "claim" | "settings" }> = {
  chart: { text: "The chart isn't finished.", at: "chart" },
  member_id: { text: "Member number", at: "insurance" },
  birth_date: { text: "Client's birth date", at: "client" },
  address: { text: "Client's address", at: "client" },
  diagnosis: { text: "A recorded diagnosis from the referring doctor", at: "insurance" },
  codes: { text: "A procedure code and units", at: "claim" },
  charge: { text: "The charge", at: "claim" },
  practice_name: { text: "Your legal business name", at: "settings" },
  practice_address: { text: "Your billing address", at: "settings" },
  practice_numbers: { text: "Your practice NPI and tax ID", at: "settings" },
  practitioner_numbers: { text: "The practitioner's billing number", at: "settings" },
};

export type Step = "ready" | "submitted" | "pending" | "rejected" | "denied" | "corrected" | "client_share" | "closed" | "reopened";
export const STEPS: Record<ClaimStatus, readonly Step[]> = {
  draft: ["ready", "closed"], ready: ["submitted", "closed"], submitted: ["pending", "rejected", "denied", "corrected", "closed"], pending: ["rejected", "denied", "corrected", "closed"],
  rejected: ["corrected", "closed"], denied: ["corrected", "client_share", "closed"], answered: ["client_share", "denied", "corrected", "closed"], closed: ["reopened"], corrected: [],
};
export const STEP_WORDS: Record<Step, { button: string; done: string; reason?: string; note?: string; fields?: readonly TextField[] }> = {
  ready: { button: "Mark ready", done: "Ready to submit." },
  submitted: { button: "Record as sent", done: "Recorded as sent." },
  pending: { button: "Insurer has it", done: "Recorded." },
  rejected: { button: "Rejected", done: "Recorded.", reason: "Why was it rejected?" },
  denied: { button: "Denied", done: "Recorded.", reason: "Why was it denied?" },
  corrected: { button: "Correct and send again", done: "A corrected copy is ready to edit.", reason: "What are you correcting?" },
  client_share: { button: "Set the client's share", done: "Saved." },
  closed: { button: "Close claim", done: "Closed.", reason: "Why are you closing it?", note: "Money still open stays without an owner until someone records the client's share." },
  reopened: { button: "Open again", done: "Open again." },
};
export const canPay = (s: ClaimStatus) => s === "submitted" || s === "pending" || s === "denied" || s === "answered";

export const EVENT_WORDS: Record<string, string> = {
  prepared: "Prepared", edited: "Edited", ready: "Marked ready", submitted: "Recorded as sent", pending: "Insurer has it", rejected: "Rejected", denied: "Denied", answered: "Payment recorded", payment_reversed: "Payment taken back",
  client_share: "Client's share set", credit_reviewed: "Extra payment reviewed", corrected: "Replaced by a corrected claim", closed: "Closed", reopened: "Opened again",
};
export const claimName = (c: Pick<Claim, "number" | "version">) => `Claim ${c.number}${c.version > 1 ? `, version ${c.version}` : ""}`;
export const lineText = (l: ClaimLine) => [l.code, l.text, l.units ? `${l.units} ${l.units === "1" ? "unit" : "units"}` : null].filter(Boolean).join(", ");
