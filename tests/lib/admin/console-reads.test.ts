import { afterEach, describe, expect, it, vi } from "vitest";
import { readHeldPurchases, readStudioFacts, readSubscriptions } from "@/lib/admin/console-reads";

afterEach(() => vi.restoreAllMocks());
const answers = (rows: unknown[] | null) => ({
  rpc: () => {
    const page = { order: () => page, range: async (from: number, to: number) => rows ? { data: rows.slice(from, to + 1), error: null } : { data: null, error: { code: "42501", message: "no" } } };
    return page;
  },
}) as never;
const row = (over: Record<string, unknown> = {}) => ({
  studio_id: "s1", plan: "solo", status: "active", pending: null, cancel_at: null, canceled_at: null, unpaid_since: null, unpaid_invoice: null,
  written_off: false, decides: true, customer_id: "cus_1", subscription_id: "sub_1", ...over,
});

describe("the operator's reads", () => {
  it("a subscription is typed", async () => {
    expect(await readSubscriptions(answers([row({ status: "past_due", unpaid_since: "2026-12-20T00:00:00Z", unpaid_invoice: "in_1" })]))).toEqual([{
      studioId: "s1", plan: "solo", status: "past_due", pending: null, cancelAt: null, canceledAt: null, unpaidSince: "2026-12-20T00:00:00Z",
      unpaidInvoice: "in_1", writtenOff: false, decides: true, customer: "cus_1", subscription: "sub_1",
    }]);
  });

  it("a failed read and a state nobody knows are null, never an empty or shorter list", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await readSubscriptions(answers(null))).toBeNull();
    expect(await readHeldPurchases(answers(null))).toBeNull();
    expect(await readStudioFacts(answers(null))).toBeNull();
    expect(log).toHaveBeenCalledTimes(3);
    expect(await readSubscriptions(answers([row(), row({ studio_id: "s2", status: "strange" })]))).toBeNull();
    expect(await readSubscriptions(answers([]))).toEqual([]);
  });

  it("held payments come with the oldest first", async () => {
    const held = (id: string, at: string) => ({ attempt_id: id, held_at: at, reason: "ambiguous_studio", plan: "studio", studio_name: "Example", owner_email: "owner@example.test", target_studio_id: null, customer_id: "cus_1", subscription_id: "sub_1" });
    expect((await readHeldPurchases(answers([held("a", "2026-12-22"), held("b", "2026-12-20")])))!.map((h) => h.id)).toEqual(["b", "a"]);
  });
});
