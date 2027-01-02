import type { StatementVisit } from "@/lib/finance/statement";
import { COLLECTED_KINDS } from "@/lib/finance/statement";
import type { ClaimWithMoney } from "./claims-server";

export type InsuranceReport = {
  serviceValue: number; collected: number; selfPay: number; clientOnInsured: number; insurer: number; refunded: number; writtenOff: number; clientOwes: number; waiting: number; unassigned: number; credit: number;
  denied: { count: number; charge: number }; visits: number;
};

export function visitNet(v: Pick<StatementVisit, "lines">): { net: number; refunded: number } {
  const collected = v.lines.reduce((n, l) => (COLLECTED_KINDS.includes(l.kind) && l.cents ? n + l.cents : n), 0);
  const back = (kinds: readonly string[]) => v.lines.reduce((n, l) => (kinds.includes(l.kind) && l.cents ? n + l.cents : n), 0);
  // Constraint: a fully refunded card was never counted as collected, so it is a refund but not a second subtraction.
  return { net: collected - back(["refunded_partial"]), refunded: back(["refunded_partial", "refunded_card_session", "refunded_card_fee"]) };
}

// Constraint: collected comes from Statements itself, so this report and Statements cannot disagree.
export function insuranceReport(visits: readonly StatementVisit[], claims: readonly ClaimWithMoney[], insuredVisits: ReadonlySet<string>): InsuranceReport {
  const byVisit = new Map<string, ClaimWithMoney>();
  for (const c of claims) if (!byVisit.has(c.appointment_id)) byVisit.set(c.appointment_id, c);
  const insured = [...byVisit.values()];
  const add = (pick: (c: ClaimWithMoney) => number) => insured.reduce((n, c) => n + pick(c), 0);
  let collected = 0, onInsured = 0, refunded = 0;
  for (const v of visits) {
    const { net, refunded: back } = visitNet(v);
    collected += net;
    refunded += back;
    if (byVisit.has(v.appointmentId) || insuredVisits.has(v.appointmentId)) onInsured += net;
  }
  const insurer = add((c) => c.split.insurer);
  const takenBack = insured.reduce((n, c) => n + c.payments.filter((p) => p.reversed_at).reduce((m, p) => m + p.posted_minor, 0), 0);
  const denied = claims.filter((c) => c.status === "denied");
  return {
    serviceValue: add((c) => c.split.charge), collected, selfPay: collected - onInsured, clientOnInsured: onInsured - insurer, insurer, refunded: Math.max(0, refunded - takenBack), writtenOff: add((c) => c.split.writtenOff), clientOwes: add((c) => c.split.clientOwes),
    waiting: add((c) => c.split.waiting), unassigned: add((c) => c.split.unassigned), credit: add((c) => c.split.credit), denied: { count: denied.length, charge: denied.reduce((n, c) => n + c.charge_minor, 0) }, visits: insured.length,
  };
}
