import { describe, expect, it } from "vitest";

import { insuranceReport, visitNet } from "@/lib/insurance/report";
import { claimGroup, claimLabel, splitVisit, STEPS, STEP_WORDS, type Claim, type ClaimStatus, type InsurancePayment, type VisitMoney } from "@/lib/insurance/claims";
import type { ClaimWithMoney } from "@/lib/insurance/claims-server";
import { suggestedLines } from "@/lib/insurance/prepare";
import { filterQuery, monthEndFilter } from "@/lib/insurance/range";
import { superbills } from "@/lib/insurance/superbill";
import { WORKSHEET_HEADERS, worksheetRows } from "@/lib/insurance/worksheet";
import type { StatementVisit } from "@/lib/finance/statement";

let n = 0;
const claim = (x: Partial<Claim> = {}): Claim => ({
  id: `c${++n}`, appointment_id: "v1", client_id: "k", case_id: "i1", payer_id: "p", number: n, version: 1, root_id: `c${n}`, replaces_id: null, status: "submitted", service_on: "2027-02-10", practitioner_id: "dov",
  lines: [{ code: "00000", text: "Electrolysis", units: "4" }], charge_minor: 20000, expected_minor: null, client_minor: null, money_currency: "usd", missing: [], submitted_on: "2027-02-28", submitted_by: "other", reference: null, reason: null, batch_id: null, revision: 1,
  snapshot: {
    visit: { on: "2027-02-10", starts: "10:00", ends: "11:00", service: "Electrolysis 60", service_id: "s" }, chart: { minutes: 60, areas: ["Chin", "Lip"], done: true }, client: { name: "Ana Example", birth_date: "1990-01-02", address: "1 Test St", phone: null },
    payer: { name: "Fictional Health", payer_code: "PC-9" }, insurance: { member_id: "M1", rank: "primary" }, diagnoses: [{ code: "EX00", text: "Recorded elsewhere", by: "Dr Example" }], approval: { number: "AP-1", starts_on: null, ends_on: null },
    practice: { business_name: "Example Clinic LLC", npi: "0000000000", tax_id: "00-0000000" }, practitioner: { id: "dov", name: "Dov", npi: "1111111111", licence: "L1", licence_region: "NY" }, country: "US",
  }, ...x,
});
const paid = (x: Partial<InsurancePayment> = {}): InsurancePayment => ({ id: `p${++n}`, claim_id: "c", root_id: "c", appointment_id: "v1", reference: "R1", received_on: "2027-03-01", paid_minor: 15000, posted_minor: 15000, credit_minor: 0, written_off_minor: 0, recorded_at: "", reversed_at: null, reverse_reason: null, credit_reviewed_at: null, credit_note: null, ...x });
const money = (total: number, received: number): VisitMoney => ({ total, received, open: total - received });
const whole = (s: ReturnType<typeof splitVisit>) => s.client + s.insurer + s.writtenOff + s.open;

describe("who owes what for one visit", () => {
  it("A: $200 with a $30 copay, $150 from the insurer and $20 written off leaves nothing", () => {
    const s = splitVisit([claim({ status: "answered" })], [paid({ written_off_minor: 2000 })], money(18000, 18000));
    expect(s).toEqual({ charge: 20000, client: 3000, insurer: 15000, writtenOff: 2000, credit: 0, open: 0, clientOwes: 0, waiting: 0, unassigned: 0 });
  });
  it("B: $170 expected is waiting for the insurer and is not collected", () => {
    expect(splitVisit([claim({ expected_minor: 17000 })], [], money(20000, 3000))).toMatchObject({ client: 3000, insurer: 0, open: 17000, waiting: 17000, clientOwes: 0, unassigned: 0 });
  });
  it("C: $100 nobody answered for stays unassigned until the owner sets a share", () => {
    const [m, p] = [money(30000, 20000), [paid()]];
    expect(splitVisit([claim({ status: "answered" })], p, m)).toMatchObject({ client: 5000, insurer: 15000, open: 10000, unassigned: 10000, clientOwes: 0 });
    expect(splitVisit([claim({ status: "answered", client_minor: 9000 })], p, m)).toMatchObject({ clientOwes: 4000, unassigned: 6000 });
  });
  it("D: a denied claim moves nothing to the client by itself", () => {
    expect(splitVisit([claim({ status: "denied", reason: "Not covered" })], [], money(20000, 0))).toMatchObject({ open: 20000, unassigned: 20000, clientOwes: 0 });
  });
  it("H: extra money from the insurer is credit until somebody reviews it, never part of the visit", () => {
    const extra = paid({ paid_minor: 25000, posted_minor: 20000, credit_minor: 5000 });
    expect(splitVisit([claim({ status: "answered" })], [extra], money(20000, 20000))).toMatchObject({ insurer: 20000, credit: 5000, open: 0 });
    expect(splitVisit([claim({ status: "answered" })], [{ ...extra, credit_reviewed_at: "x" }], money(20000, 20000)).credit).toBe(0);
  });
  it("leaves out a payment that was taken back and a version that was replaced", () => {
    const s = splitVisit([claim({ status: "corrected", client_minor: 0 }), claim({ status: "submitted", version: 2 })], [paid({ reversed_at: "x" })], money(20000, 3000));
    expect(s).toMatchObject({ insurer: 0, client: 3000, waiting: 17000 });
  });
  it("6: a share one insurer set isn't owed while another still has the claim", () => {
    const [first, second] = [claim({ status: "answered", client_minor: 8000 }), claim({ case_id: "i2" })];
    expect(splitVisit([first, second], [paid({ paid_minor: 12000, posted_minor: 12000 })], money(20000, 12000))).toMatchObject({ clientOwes: 0, waiting: 8000, unassigned: 0 });
    expect(splitVisit([first, { ...second, status: "denied" }], [paid({ paid_minor: 12000, posted_minor: 12000 })], money(20000, 12000))).toMatchObject({ clientOwes: 8000, waiting: 0 });
  });
  it("adds up for any mix of amounts", () => {
    for (let i = 0; i < 500; i++) {
      const r = (max: number) => Math.floor(Math.random() * (max + 1));
      const total = 1 + r(200000), off = r(total), insurer = r(total - off), client = r(total - off - insurer);
      const s = splitVisit([claim({ status: "answered", charge_minor: total, client_minor: r(1) ? r(total) : null })], insurer + off > 0 ? [paid({ paid_minor: insurer, posted_minor: insurer, written_off_minor: off })] : [], money(total - off, insurer + client));
      expect(whole(s)).toBe(s.charge); expect(s.charge).toBe(total);
      expect(s.clientOwes + s.unassigned + s.waiting).toBe(s.open);
      expect(Math.min(...Object.values(s))).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("the word for a claim", () => {
  it("never says paid for a claim that was only prepared or sent", () => {
    const word = (status: ClaimStatus, open: number, x: Partial<Claim> = {}) => claimLabel(claim({ status, ...x }), { open }).word;
    for (const s of ["draft", "ready", "submitted", "pending", "rejected", "denied", "closed", "corrected"] as const) expect(word(s, 0)).not.toMatch(/paid/i);
    expect([word("draft", 1, { missing: ["codes"] }), word("submitted", 1, { version: 2 }), word("answered", 1), word("answered", 0)]).toEqual(["Missing information", "Resubmitted", "Partially paid", "Paid"]);
  });
  it("asks for a reason wherever the database needs one, and offers no step on a replaced claim", () => {
    for (const s of ["rejected", "denied", "corrected", "closed"] as const) expect(STEP_WORDS[s].reason).toBeTruthy();
    expect(STEPS.corrected).toEqual([]);
  });
});

describe("where a claim stands in the list", () => {
  const group = (status: ClaimStatus, unassigned: number, selfPay = false, credit = 0) => claimGroup({ status }, { unassigned, credit }, selfPay);
  it("a closed claim needs the owner while its money has no owner, unless the visit is self-pay", () => {
    expect([group("closed", 5000), group("closed", 0), group("closed", 5000, true)]).toEqual(["you", "done", "done"]);
  });
  it("the other claims stand where they stood", () => {
    expect([group("submitted", 0), group("pending", 0), group("answered", 5000), group("answered", 0), group("draft", 0), group("denied", 0), group("closed", 0, true, 100)]).toEqual(["waiting", "waiting", "you", "done", "you", "you", "you"]);
  });
  it("closing says that the open money stays without an owner", () => expect(STEP_WORDS.closed.note).toMatch(/without an owner until someone records the client's share/));
});

describe("codes from the owner's own list", () => {
  const codes = [{ code: "A", minutes: "15", service_id: "s" }, { code: "B", minutes: "15" }, { text: "no code" }];
  it("uses the service's codes, and units only when the charted minutes divide exactly", () => {
    expect(suggestedLines(codes, { serviceId: "s", minutes: 60 })).toEqual([{ code: "A", units: "4" }]);
    expect(suggestedLines(codes, { serviceId: "s", minutes: 50 })).toEqual([{ code: "A" }]);
    expect(suggestedLines(codes, { serviceId: "other", minutes: null })).toEqual([{ code: "B" }]);
    expect(suggestedLines([], { serviceId: "s", minutes: 60 })).toEqual([]);
  });
});

describe("month end", () => {
  it("starts on last month and takes only a real range", () => {
    expect(monthEndFilter({}, "2027-03-05")).toMatchObject({ from: "2027-02-01", to: "2027-02-28", payer: null });
    expect(monthEndFilter({}, "2027-01-31")).toMatchObject({ from: "2026-12-01", to: "2026-12-31" });
    expect(monthEndFilter({ from: "2027-03-02", to: "2027-03-01", payer: "x" }, "2027-03-05")).toMatchObject({ from: "2027-02-01", payer: null });
    expect(filterQuery({ from: "2027-02-01", to: "2027-02-28", payer: null, practitioner: null })).toBe("from=2027-02-01&to=2027-02-28");
  });
  it("puts the charge on one line only, and every column has a value or is empty", () => {
    const rows = worksheetRows([claim({ lines: [{ code: "A", units: "1" }, { code: "B", units: "2" }] }), claim({ lines: [], charge_minor: 5000 })], () => "Ready to submit");
    expect(rows.map((r) => [r["Procedure code"], r["Claim charge"], r.Currency])).toEqual([["A", "200.00", "USD"], ["B", "", "USD"], ["", "50.00", "USD"]]);
    expect(rows[0]).toMatchObject({ "Payer ID": "PC-9", "Diagnosis codes": "EX00", "Member number": "M1", "Approval number": "AP-1" });
    for (const r of rows) for (const h of WORKSHEET_HEADERS) expect(typeof r[h], h).toBe("string");
  });
});

const withSplit = (c: Claim, payments: InsurancePayment[], m: VisitMoney): ClaimWithMoney => ({ ...c, payments, selfPay: false, split: splitVisit([c], payments, m) });
describe("superbills", () => {
  it("keeps practitioners, insurances and currencies apart, and never repeats a visit for the second insurance", () => {
    const a = withSplit(claim({ service_on: "2027-02-10" }), [paid()], money(20000, 18000)), b = withSplit(claim({ service_on: "2027-02-03", appointment_id: "v2" }), [], money(20000, 0));
    const other = withSplit(claim({ practitioner_id: "noa", appointment_id: "v3" }), [], money(20000, 0)), cad = withSplit(claim({ money_currency: "cad", appointment_id: "v4" }), [], money(20000, 0));
    const second = withSplit(claim({ case_id: "i2", snapshot: { ...claim().snapshot, insurance: { member_id: "M2", rank: "secondary" } } }), [], money(20000, 18000));
    const made = superbills([a, b, other, cad, second]);
    expect(made.map((s) => [s.currency, s.visits.length])).toEqual([["usd", 2], ["usd", 1], ["cad", 1]]);
    expect(made[0]).toMatchObject({ from: "2027-02-03", to: "2027-02-10", total: { charge: 40000, client: 3000, insurer: 15000, writtenOff: 0, open: 22000 } });
    expect(made[0].visits[0].detail).toBe("60 minutes, Chin, Lip");
  });
  it("names no US number for a Canadian practice", () => {
    const s = claim().snapshot;
    const [bill] = superbills([withSplit(claim({ money_currency: "cad", snapshot: { ...s, country: "CA", practice: { business_name: "Example Studio Inc.", tax_id: "000000000" }, practitioner: { id: "dov", name: "Dov", licence: "R1", licence_region: "ON" } } }), [], money(20000, 0))]);
    expect([...bill.practice, ...bill.practitioner].join(" ")).toBe("Example Studio Inc. Business number 000000000 Dov Registration R1, ON");
  });
});

describe("the insurance report", () => {
  const line = (kind: string, cents: number) => ({ kind, cents }) as StatementVisit["lines"][number];
  const visit = (id: string, ...lines: StatementVisit["lines"]): StatementVisit => ({ appointmentId: id, startsAt: "", practitionerId: null, lines });
  it("splits what Statements collected, and counts the insurer's money once", () => {
    const insured = withSplit(claim({ status: "answered" }), [paid({ written_off_minor: 2000 })], money(18000, 18000));
    const visits = [visit("v1", line("collected_cash", 3000), line("collected_other_external", 15000)), visit("self", line("collected_card_session", 9000), line("refunded_partial", 1000))];
    const r = insuranceReport(visits, [insured], new Set());
    expect(visitNet(visits[1])).toEqual({ net: 8000, refunded: 1000 });
    expect(r).toMatchObject({ collected: 26000, selfPay: 8000, clientOnInsured: 3000, insurer: 15000, writtenOff: 2000, refunded: 1000, serviceValue: 20000, waiting: 0, visits: 1 });
    expect(r.selfPay + r.clientOnInsured + r.insurer).toBe(r.collected);
  });
  it("13: counts an insured visit without a claim as insured, and a fully refunded card as a refund that was never collected", () => {
    const r = insuranceReport([visit("v2", line("collected_cash", 3000)), visit("self", line("refunded_card_session", 9000))], [], new Set(["v2"]));
    expect(r).toMatchObject({ collected: 3000, clientOnInsured: 3000, selfPay: 0, refunded: 9000 });
  });
});
