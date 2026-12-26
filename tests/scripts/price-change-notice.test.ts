import { describe, expect, it, vi } from "vitest";
// @ts-expect-error plain JavaScript module without types
import { parseArgs, run } from "@/scripts/billing/price-change-notice.mjs";

const NOW = Date.parse("2026-12-25T12:00:00Z");
const LINE = ["--database", "db.example.test", "--price", "price_old", "--new-amount", "5900", "--from", "2027-03-01"];
const sub = (id: string, over = {}) => ({ id, status: "active", cancel_at: null, cancel_at_period_end: false, discounts: [], metadata: { hone_attempt_id: "attempt-" + id }, items: { has_more: false, data: [{ quantity: 1 }] }, ...over });

async function go(extra: string[], subs: ReturnType<typeof sub>[], answers: Array<string | Error> = []) {
  const said: string[] = [];
  const owe = vi.fn(async () => { const answer = answers.shift() ?? "owed"; if (answer instanceof Error) throw answer; return answer; });
  const code = await run(parseArgs([...LINE, ...extra], NOW), {
    price: async () => ({ currency: "usd", unit_amount: 4900, livemode: false }),
    subscriptions: async function* () { yield* subs; }, owe, say: (line: string) => said.push(line),
  });
  return { code, owe, said: said.join("\n") };
}

describe("telling owners about a new price", () => {
  it("without --owe it counts and writes nothing", async () => {
    const { code, owe, said } = await go([], [sub("1"), sub("2", { cancel_at_period_end: true }), sub("3", { discounts: ["di_1"] }), sub("4", { status: "canceled" })]);
    expect(code).toBe(0);
    expect(owe).not.toHaveBeenCalled();
    expect(said).toContain("1 owners get the email.");
    expect(said).toContain("2 do not: the subscription ends or has ended.");
    expect(said).toContain("1 do not: it has a discount or an agreed price");
    expect(said).not.toMatch(/attempt-|di_1/);
  });

  it("with --owe it writes one for each, with the price they pay now", async () => {
    const { code, owe, said } = await go(["--owe", "--expect", "2"], [sub("1"), sub("2")], ["owed", "already"]);
    expect(code).toBe(0);
    expect(owe.mock.calls).toEqual(["1", "2"].map((id) => [{ p_attempt: "attempt-" + id, p_subscription: id, p_old_minor: 4900, p_new_minor: 5900, p_from: "2027-03-01" }]));
    expect(said).toContain("1 written now, 1 written before.");
  });

  it("stops when the number is another one than in the dry run", async () => {
    const { code, owe } = await go(["--owe", "--expect", "1"], [sub("1"), sub("2")]);
    expect([code, owe.mock.calls.length]).toEqual([2, 0]);
  });

  it("goes on after a failure and says so", async () => {
    const { code, said } = await go(["--owe", "--expect", "2"], [sub("1"), sub("2")], [new Error("x"), "other"]);
    expect(code).toBe(1);
    expect(said).toContain("1 could not be written");
    expect(said).toContain("1 do not: the owner was already told another price");
  });

  it.each([
    [["--from", "2027-01-20"], "32 to 365 days"], [["--from", "2027-02-30"], "must be a day"], [["--new-amount", "59.00"], "in cents"], [["--price", "prod_1"], "price_ id"],
    [["--owe"], "--expect"], [["--expect", "2"], "--expect"], [["--send"], "unknown"],
  ])("refuses %j", (extra, why) => expect(() => parseArgs([...LINE, ...extra], NOW)).toThrow(why));

  it("on the day it names who was told 30 days before, and who has to wait", async () => {
    const said: string[] = [];
    const owe = vi.fn();
    const told = vi.fn(async () => [{ subscription_id: "sub_told", told_at: "2027-01-10T00:00:00Z" }, { subscription_id: "sub_unsent", told_at: null }, { subscription_id: "sub_late", told_at: "2027-02-10T00:00:00Z" }]);
    const code = await run(parseArgs([...LINE, "--told"], Date.parse("2027-03-01T12:00:00Z")), {
      price: async () => ({ currency: "usd", unit_amount: 4900, livemode: false }), owe, told, say: (line: string) => said.push(line),
      subscriptions: async function* () { yield* [sub("sub_told"), sub("sub_unsent"), sub("sub_late"), sub("sub_new"), sub("sub_agreed", { discounts: ["di_1"] })]; },
    });
    expect([code, owe.mock.calls.length]).toEqual([0, 0]);
    expect(told).toHaveBeenCalledWith({ p_old_minor: 4900, p_new_minor: 5900, p_from: "2027-03-01" });
    expect(said.slice(1)).toEqual([
      "1 were told 30 days before. Only these may be moved to the new price:", "  sub_told",
      "3 were not told in time. Leave them at the old price and write to them with a later day:", "  sub_unsent", "  sub_late", "  sub_new",
      "1 are not in either list: it has a discount or an agreed price: write to the owner by hand.",
    ]);
    expect(() => parseArgs([...LINE, "--told", "--owe", "--expect", "1"], NOW)).toThrow("--told only reads");
  });

  it("needs the name of the database", () => expect(() => parseArgs(LINE.slice(2), NOW)).toThrow("--database"));
});
