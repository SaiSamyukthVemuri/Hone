import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { planForHeldNumber, planForNewNumber } from "@/lib/sms/number-plan";

const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-28T15:00:00Z");
type Rpc = { data: unknown; error: unknown };
const asked: [string, unknown][] = [];
const answering = (answer: Rpc | Error) => ({ rpc: async (fn: string, args: unknown) => {
  asked.push([fn, args]);
  if (answer instanceof Error) throw answer;
  return answer;
} }) as unknown as SupabaseClient;
const row = (over: Record<string, unknown>): Rpc => ({ data: [{ studio_id: STUDIO, status: "active", cancel_at: null, ...over }], error: null });
afterEach(() => {
  asked.length = 0;
  vi.unstubAllEnvs();
});

describe("a new number needs a paid subscription that is good today", () => {
  it.each<[string, Rpc | Error, string]>([
    ["paid and running", row({}), "ok"],
    ["canceled for a later day, paid until then", row({ status: "canceling", cancel_at: "2027-01-10T00:00:00Z" }), "ok"],
    ["a cancellation asked for, not set yet", row({ status: "canceling" }), "ok"],
    ["its last paid day has passed", row({ status: "canceling", cancel_at: "2026-12-28T14:59:59Z" }), "no_plan"],
    ["an unpaid invoice, inside the seven days of grace", row({ status: "past_due" }), "no_plan"],
    ["an unpaid invoice, after them", row({ status: "paused" }), "no_plan"],
    ["canceled", row({ status: "canceled" }), "no_plan"],
    ["no subscription at all, for example a free arrangement", { data: [], error: null }, "no_plan"],
    ["a status nobody knows", row({ status: "trial" }), "unreadable"],
    ["another studio's row", row({ studio_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }), "unreadable"],
    ["a day that is no day", row({ status: "canceling", cancel_at: "soon" }), "unreadable"],
    ["two rows", { data: [{}, {}], error: null }, "unreadable"],
    ["a failed read", { data: null, error: { code: "57014" } }, "unreadable"],
    ["a function that is not there yet", { data: null, error: { code: "PGRST202" } }, "unreadable"],
    ["a lost connection", new Error("fetch failed"), "unreadable"],
  ])("%s", async (_name, answer, said) => {
    expect(await planForNewNumber(answering(answer), STUDIO, NOW)).toBe(said);
    expect(asked).toEqual([["hone_admin_subscriptions", { p_studio: STUDIO }]]);
  });
  it.each([[STUDIO, "ok"], ["", "no_plan"], ["not-a-list", "no_plan"], [`${STUDIO},broken`, "no_plan"], ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "no_plan"]])("the operator's list %j: %s", async (list, said) => {
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", list);
    expect(await planForNewNumber(answering({ data: [], error: null }), STUDIO, NOW)).toBe(said);
  });
  it("the list for the shared number is no exception", async () => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", STUDIO);
    expect(await planForNewNumber(answering({ data: [], error: null }), STUDIO, NOW)).toBe("no_plan");
  });
});

describe("a number that exists follows the rule its texts follow (0722)", () => {
  it.each<[Rpc, string]>([
    [{ data: "runs", error: null }, "ok"], [{ data: "no_plan", error: null }, "no_plan"], [{ data: "no_number", error: null }, "unreadable"], [{ data: null, error: { code: "57014" } }, "unreadable"],
  ])("%j", async (answer, said) => {
    expect(await planForHeldNumber(answering(answer), STUDIO)).toBe(said);
    expect(asked).toEqual([["studio_own_number_plan", { p_studio_id: STUDIO }]]);
  });
});
