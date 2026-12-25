import { describe, expect, it } from "vitest";

import { bpsFrom, minorFrom, moneyLabel } from "@/lib/insurance/input";
import { checkState, visitStatus, type VisitFact } from "@/lib/insurance/status";

const base: VisitFact = {
  id: "v", client_id: "c", practitioner_id: null, service_id: null, status: "confirmed", on: "2027-03-10", today: "2027-03-01", at: "2027-03-10T15:00:00Z", booked_minutes: 60, chart: null, track_approvals: true, check_every_days: 30, revision: null,
  coverage: "insurance", uses: null, second_case_id: null, case: { id: "k", payer: "Fictional Health", payer_id: "p", starts_on: "2027-01-01", ends_on: null, archived: false, member: true, diagnosis: true },
  approval: { id: "a", starts_on: null, ends_on: "2027-12-31", unit: "visits", approved: 10, used: 2, booked: 1, before: 2, letter: true }, check: { result: "verified", treatment: "covered", on: "2027-02-20", next_check_on: null },
};
const say = (x: Partial<VisitFact>) => visitStatus({ ...base, ...x });

describe("one word for each visit", () => {
  it("says verified only for a recent answer about electrolysis, or an approval", () => {
    expect(say({}).word).toBe("Verified");
    expect(say({ approval: null, check: { ...base.check!, treatment: "not_stated" } })).toMatchObject({ word: "Insurance", why: "The policy is active. Coverage of electrolysis wasn't confirmed." });
  });
  it.each([
    ["no coverage on the date", { coverage: "none", case: null }, "Check", "coverage"], ["outside the coverage dates", { on: "2026-12-31" }, "Check", "coverage"],
    ["no member number", { case: { ...base.case!, member: false } }, "Missing", "coverage"], ["never checked", { check: null }, "Check", "check"],
    ["an old check", { check: { ...base.check!, on: "2027-01-02" } }, "Check", "check"], ["no answer from the insurer", { check: { ...base.check!, result: "unavailable" } }, "Check", "check"],
    ["not covered", { check: { ...base.check!, treatment: "not_covered" } }, "Check", "check"], ["approval used up", { approval: { ...base.approval!, before: 10 } }, "Check", "approval"],
    ["outside the approval", { approval: { ...base.approval!, ends_on: "2027-03-05" } }, "Check", "approval"], ["no letter", { approval: { ...base.approval!, letter: false } }, "Missing", "document"],
    ["approval ending", { approval: { ...base.approval!, ends_on: "2027-03-12" } }, "Expiring", "approval"], ["two visits left", { approval: { ...base.approval!, used: 7 } }, "Expiring", "approval"],
  ] as const)("%s", (_n, x, word, step) => { expect(say(x as Partial<VisitFact>)).toMatchObject({ word, step }); });
  it("never shows a failed or unknown answer as covered or refused", () => {
    expect(checkState({ result: "unavailable", treatment: "covered", on: "2027-03-01", next_check_on: null }, "2027-03-01", 30)).toBe("Verification unavailable");
    expect(checkState(null, "2027-03-01", 30)).toBe("Not checked");
    expect(checkState({ ...base.check!, next_check_on: "2027-02-28" }, "2027-03-01", 30)).toBe("Expired");
  });
  it("leaves approvals out when the studio doesn't track them", () => { expect(say({ track_approvals: false, approval: { ...base.approval!, before: 99, letter: false } }).word).toBe("Verified"); });
});
describe("amounts", () => {
  it("reads whole cents and nothing else", () => {
    expect(["30", "$1,200.5", "0.07", "", "1.234", "-5", "abc"].map(minorFrom)).toEqual([3000, 120050, 7, null, undefined, undefined, undefined]);
    expect(["20%", "12.5", "101", ""].map(bpsFrom)).toEqual([2000, 1250, undefined, null]);
    expect(moneyLabel(-123456, "usd")).toBe("-$1,234.56 USD");
  });
});
