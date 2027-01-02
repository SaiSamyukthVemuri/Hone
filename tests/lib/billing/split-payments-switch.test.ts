import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ answers: [] as Array<{ data: unknown; error: unknown } | Error>, calls: 0 }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/server", () => ({ inferStripeLivemode: () => false }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: async () => {
      db.calls += 1;
      const answer = db.answers.length > 1 ? db.answers.shift()! : db.answers[0];
      if (answer instanceof Error) throw answer;
      return answer;
    },
  }),
}));

import { readSplitPaymentsSwitch, splitPaymentsEnabled } from "@/lib/billing/visit-payments";

const badGateway = { data: null, error: { message: "An invalid response was received from the upstream server" } };
const settle = async <T,>(p: Promise<T>) => { await vi.runAllTimersAsync(); return p; };

describe("the split payments switch: a read that fails is not an answer", () => {
  let logged: string[];
  beforeEach(() => {
    vi.useFakeTimers();
    db.answers = []; db.calls = 0; logged = [];
    vi.spyOn(console, "error").mockImplementation((line: unknown) => { logged.push(String(line)); });
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it.each([[true, "on"], [false, "off"]] as const)("a real answer of %s is %s, asked once", async (data, expected) => {
    db.answers = [{ data, error: null }];
    expect(await settle(readSplitPaymentsSwitch("s1"))).toBe(expected);
    expect(db.calls).toBe(1);
  });

  it.each([["an error answer", badGateway], ["a dropped connection", new TypeError("fetch failed")]])("%s is asked again, and the real answer wins", async (_what, first) => {
    db.answers = [first, { data: true, error: null }];
    expect(await settle(readSplitPaymentsSwitch("s1"))).toBe("on");
    expect(db.calls).toBe(2);
    expect(logged).toEqual([]);
  });

  it.each([
    ["an insured visit takes parts", { data: true, error: null }, "on"],
    ["any other visit keeps the studio's switch", { data: false, error: null }, "off"],
    ["a database without 0671 keeps the studio's switch", { data: null, error: { code: "42501" } }, "off"],
    ["an unreadable answer is unknown", { data: null, error: { code: "57014" } }, "unknown"],
  ] as const)("with the switch off, %s", async (_what, visit, expected) => {
    db.answers = expected === "unknown" ? [{ data: false, error: null }, visit, { data: false, error: null }, visit, { data: false, error: null }, visit] : [{ data: false, error: null }, visit];
    expect(await settle(readSplitPaymentsSwitch("s1", "v1"))).toBe(expected);
  });

  it("a read that keeps failing is unknown, never off, and is logged without the studio", async () => {
    db.answers = [badGateway];
    expect(await settle(readSplitPaymentsSwitch("studio-secret"))).toBe("unknown");
    expect(db.calls).toBe(3);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("split_payments_switch_unreadable");
    expect(logged[0]).not.toContain("studio-secret");
  });

  it("the yes-or-no form stays closed when the switch cannot be read", async () => {
    db.answers = [badGateway];
    expect(await settle(splitPaymentsEnabled("s1"))).toBe(false);
  });
});
