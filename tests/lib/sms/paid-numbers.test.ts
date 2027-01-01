import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("server-only", () => ({}));
const alerts: { severity: string; event: string; message: string; dedupeKey?: string; safeDetails?: unknown }[] = [];
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: (typeof alerts)[number]) => void alerts.push(a) }));
const { readPaidNumbers } = await import("@/lib/sms/paid-numbers");
const { alertNumbersWithoutPlan } = await import("@/lib/sms/number-without-plan-alert");

const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PHONE = "+18445550123";
const BOUGHT = "2026-12-28T15:00:00Z";
const NOW = new Date("2027-01-15T12:00:00Z");
type World = { accounts?: unknown; sender?: Record<string, unknown> | null; registration?: string | null; plan?: unknown; stateFails?: boolean };
function admin({ accounts, sender, registration = "pending", plan = "runs", stateFails }: World = {}) {
  const live = sender === null ? null : { id: "sender", status: "awaiting_verification", phone_number: PHONE, provisioned_at: BOUGHT, ...sender };
  return {
    rpc: async (fn: string) => {
      if (fn === "texting_cost_overview") return accounts === null ? { data: null, error: { code: "57014" } } : { data: accounts ?? [account()], error: null };
      if (fn === "studio_own_number_plan") return { data: plan, error: null };
      if (stateFails) return { data: null, error: { code: "57014" } };
      return { error: null, data: {
        senders: live ? [live] : [], campaign_bindings: [],
        registrations: live && registration ? [{ sender_id: "sender", phone_number: live.phone_number, kind: "toll_free_verification", status: registration, missing_information: null, provider_reference: "HH1", updated_at: "v1" }] : [],
      } };
    },
  } as unknown as SupabaseClient;
}
// numbers_usd null: Twilio's own cost figures were never read for this account.
const account = (over: Record<string, unknown> = {}) => ({ studio_id: STUDIO, reference: "3f2a", account_state: "active", numbers_usd: null, ...over });
const only = async (world: World) => (await readPaidNumbers(admin(world)))![0]!;

beforeEach(() => void (alerts.length = 0));

describe("every number Hone pays for", () => {
  it.each([[null, "request_not_sent"], ["pending", "waiting"], ["requires_information", "changes_needed"], ["approved", "approved"], ["rejected", "refused"]])("a request that is %s is listed as %s, with its day and price, before Twilio's costs are read", async (registration, standing) => {
    expect(await readPaidNumbers(admin({ registration }))).toEqual([{ account: "3f2a", studioId: STUDIO, phone: PHONE, boughtAt: BOUGHT, monthUsd: 2.15, billedThisMonthUsd: null, standing, plan: "runs" }]);
  });
  it("bought a minute ago, with no request yet: listed", async () => {
    expect(await only({ registration: null })).toMatchObject({ phone: PHONE, monthUsd: 2.15 });
  });
  it.each(["provisioning", "error"])("a setup in state %s may have bought a number: listed, price not known", async (status) => {
    expect(await only({ sender: { status, phone_number: null, provisioned_at: null } })).toMatchObject({ standing: "setup_unfinished", phone: null, boughtAt: null, monthUsd: null });
  });
  it.each([["suspended", "suspended"], ["releasing", "being_given_back"]])("a number that is %s still costs money: listed", async (status, standing) => {
    expect(await only({ sender: { status } })).toMatchObject({ standing, monthUsd: 2.15 });
  });
  it("a suspended account still pays for its number; a closed one and one without a number do not", async () => {
    expect(await readPaidNumbers(admin({ accounts: [account({ account_state: "suspended" }), account({ reference: "c1", account_state: "closed" })] }))).toHaveLength(1);
    expect(await readPaidNumbers(admin({ sender: null }))).toEqual([]);
  });
  it("Twilio bills a number that Hone has no record of: listed, and no claim that the plan ended", async () => {
    const world: World = { sender: null, plan: "no_number", accounts: [account({ numbers_usd: "2.15" })] };
    expect(await only(world)).toMatchObject({ standing: "no_record", phone: null, monthUsd: null, billedThisMonthUsd: 2.15 });
    expect(await alertNumbersWithoutPlan(admin(world), NOW)).toEqual({ ok: true, without_plan: 0, unread: 0 });
    expect(await readPaidNumbers(admin({ ...world, accounts: [account({ numbers_usd: "0" })] }))).toEqual([]);
  });
  it("what cannot be read stays in the list and says so; a failed list is not an empty one", async () => {
    expect(await only({ stateFails: true })).toMatchObject({ standing: "unreadable", monthUsd: null });
    expect(await readPaidNumbers(admin({ accounts: null }))).toBeNull();
  });
  it("a deleted studio's account is listed with what Twilio billed", async () => {
    expect(await only({ accounts: [account({ studio_id: null, numbers_usd: "2.15" })] })).toMatchObject({ studioId: null, standing: "studio_deleted", billedThisMonthUsd: 2.15 });
  });
});

describe("Hone's team is told about a number that costs money without a plan", () => {
  const run = (world: World) => alertNumbersWithoutPlan(admin(world), NOW);
  it("one critical alert a month for each number, without a phone number in it", async () => {
    expect(await run({ plan: "no_plan" })).toEqual({ ok: true, without_plan: 1, unread: 0 });
    expect(alerts).toEqual([expect.objectContaining({ severity: "critical", event: "sms_number_without_plan", dedupeKey: "3f2a:2027-01" })]);
    expect(JSON.stringify(alerts)).not.toContain(PHONE);
    expect(alerts[0]!.message).toContain("Hone gives nothing back by itself.");
  });
  it("a running plan alerts nobody", async () => {
    expect(await run({})).toEqual({ ok: true, without_plan: 0, unread: 0 });
    expect(alerts).toEqual([]);
  });
  it.each([["2.15", 1], ["0", 0], [null, 0]])("a deleted studio's account billed %s: %i alerts", async (numbers_usd, count) => {
    expect((await run({ accounts: [account({ studio_id: null, numbers_usd })] })).without_plan).toBe(count);
    expect(alerts).toHaveLength(count);
  });
  it("a plan nobody can read is a warning and a failed run, never a claim that it ended", async () => {
    expect(await run({ plan: "constructor?" })).toEqual({ ok: false, without_plan: 0, unread: 1 });
    expect(alerts.map((a) => [a.severity, a.event])).toEqual([["warning", "sms_number_plan_not_read"]]);
  });
  it("a list nobody can read is a failed run", async () => {
    expect((await run({ accounts: null })).ok).toBe(false);
  });
});
