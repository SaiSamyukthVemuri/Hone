import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StudioSubscription } from "@/lib/admin/console-reads";
import type { BillingSubscription } from "@/lib/subscriptions/billing-client";
import { compareSubscription, findDifferences, unknownToHone } from "@/lib/subscriptions/compare";
import { ENV_ON, STUDIO_PRICE, subscription } from "./helpers/fake-billing-client";

const { asked, insert, open, notify, list, find, hone } = vi.hoisted(() => ({ asked: vi.fn(), insert: vi.fn(), open: vi.fn(), notify: vi.fn(), list: vi.fn(), find: vi.fn(), hone: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/ops/alert-email", () => ({ notifyCriticalOpsAlert: notify }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => {
    const chain = { select: () => chain, eq: (...of: unknown[]) => { asked(...of); return chain; }, is: () => chain, limit: open };
    const write = (alert: unknown) => { const answer = Promise.resolve(insert(alert)); return Object.assign(answer, { abortSignal: () => answer }); };
    return { from: () => ({ ...chain, insert: write }) };
  },
}));
vi.mock("@/lib/admin/console-reads", () => ({ readSubscriptions: hone }));
vi.mock("@/lib/subscriptions/billing-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/subscriptions/billing-client")>()),
  createBillingStripeClient: () => ({ allSubscriptions: list, findSubscription: find }),
}));

const END = 2_000_000_000;
const row = (over: Partial<StudioSubscription> = {}): StudioSubscription => ({
  studioId: "studio-1", plan: "solo", status: "active", pending: null, cancelAt: null, canceledAt: null, unpaidSince: null, unpaidInvoice: null,
  writtenOff: false, decides: true, customer: "cus_1", subscription: "sub_1", ...over,
});
const kinds = (r: StudioSubscription, sub: BillingSubscription | null) => compareSubscription(r, sub, ENV_ON).map((d) => d.kind);
const AT = "2026-12-20T00:00:00Z";

describe("Hone's subscription beside Stripe's", () => {
  it.each<[string, Partial<StudioSubscription>, BillingSubscription | null]>([
    ["an active one", {}, subscription()],
    ["one that waits for a payment on both sides", { status: "past_due", unpaidSince: AT }, subscription({ status: "past_due" })],
    ["one that is over on both sides", { status: "canceled", canceledAt: AT }, subscription({ status: "canceled" })],
    ["one that ended here and is gone there", { status: "canceled", canceledAt: AT }, null],
    ["one that ends on the same day", { status: "canceling", cancelAt: new Date(END * 1000).toISOString() }, subscription({ cancel_at_period_end: true })],
    ["an unpaid invoice the operator wrote off", { unpaidSince: AT, writtenOff: true }, subscription()],
    ["a change that is on its way", { pending: "studio" }, subscription({}, { id: STUDIO_PRICE, unit_amount: 9900 })],
  ])("%s is no difference", (_, over, sub) => expect(kinds(row(over), sub)).toEqual([]));

  it.each<[string, Partial<StudioSubscription>, BillingSubscription | null]>([
    ["missing", {}, null],
    ["owner", {}, subscription({ customer: "cus_2" })],
    ["owner", {}, subscription({ livemode: true })],
    ["ended", {}, subscription({ status: "canceled" })],
    ["still_charging", { status: "canceled", canceledAt: AT }, subscription()],
    ["unpaid", {}, subscription({ status: "past_due" })],
    ["paid", { status: "paused", unpaidSince: AT }, subscription()],
    ["plan", {}, subscription({}, { id: STUDIO_PRICE, unit_amount: 9900 })],
    ["price", {}, subscription({}, { id: "price_unknown" })],
    ["price", {}, subscription({}, { unit_amount: 100 })],
    ["price", {}, subscription({}, {}, { quantity: 2 })],
    ["end_date", {}, subscription({ cancel_at_period_end: true })],
    ["end_date", { status: "canceling", cancelAt: AT }, subscription()],
  ])("finds: %s", (kind, over, sub) => expect(kinds(row(over), sub)).toEqual([kind]));

  it("a subscription without a studio counts only when it is Hone's and may charge", () => {
    const own = subscription({ metadata: { hone_attempt_id: "a" } });
    expect(unknownToHone(own, new Set(), ENV_ON)).toMatchObject({ kind: "unknown", subscription: "sub_1" });
    expect(unknownToHone(own, new Set(["sub_1"]), ENV_ON)).toBeNull();
    expect(unknownToHone(subscription(), new Set(), ENV_ON)).toBeNull();
    for (const status of ["canceled", "incomplete", "incomplete_expired"]) expect(unknownToHone({ ...own, status }, new Set(), ENV_ON)).toBeNull();
  });

  it("only what the second look also finds is a difference", async () => {
    const pause = vi.fn(async () => undefined);
    const readHone = vi.fn().mockResolvedValueOnce([row(), row({ studioId: "studio-2", subscription: "sub_2" })]).mockResolvedValueOnce([row({ canceledAt: AT }), row({ studioId: "studio-2", subscription: "sub_2" })]);
    const found = await findDifferences({ env: ENV_ON, readHone, listStripe: async () => [subscription({ status: "canceled" })], readStripe: async () => null }, pause);
    expect(found).toEqual([{ kind: "missing", subscription: "sub_2", studio: "studio-2", hone: "active", stripe: "none" }]);
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("without a difference it looks once", async () => {
    const pause = vi.fn(async () => undefined);
    expect(await findDifferences({ env: ENV_ON, readHone: async () => [row()], listStripe: async () => [], readStripe: async () => subscription() }, pause)).toEqual([]);
    expect(pause).not.toHaveBeenCalled();
  });
});

describe("the daily job", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); vi.useRealTimers(); });
  async function daily(token = "cron", wait = 60_000) {
    vi.useFakeTimers();
    for (const [name, value] of Object.entries({ ...ENV_ON, CRON_SECRET: "cron" })) vi.stubEnv(name, value);
    const { GET } = await import("@/app/api/cron/subscription-compare/route");
    const answer = GET(new Request("http://localhost/api/cron/subscription-compare", { headers: { authorization: "Bearer " + token } }));
    await vi.advanceTimersByTimeAsync(wait);
    return answer;
  }

  it("saves one operator alert for each difference, without the studio's own feed", async () => {
    hone.mockResolvedValue([row()]); list.mockResolvedValue([subscription({ status: "canceled" })]);
    open.mockResolvedValue({ data: [], error: null }); insert.mockResolvedValue({ error: null });
    const res = await daily();
    expect([res.status, await res.json()]).toEqual([200, { differences: 1 }]);
    expect(insert).toHaveBeenCalledTimes(1);
    expect(insert.mock.calls[0][0]).toMatchObject({ event: "subscription_differs_from_stripe", severity: "critical", studio_id: null, safe_details: { kind: "ended", subscription_id: "sub_1", studio_id: "studio-1" } });
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("says nothing again while that alert is open", async () => {
    hone.mockResolvedValue([row()]); list.mockResolvedValue([subscription({ status: "canceled" })]);
    open.mockResolvedValue({ data: [{ id: "x" }], error: null });
    expect((await daily()).status).toBe(200);
    expect(insert).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("an end day that differs is one alert, also on the next day, and shows both days", async () => {
    hone.mockResolvedValue([row()]); list.mockResolvedValue([subscription({ cancel_at_period_end: true })]);
    // The store answers from what the real redaction left in it.
    const stored: Array<Record<string, string>> = [];
    insert.mockImplementation(async (alert) => { stored.push(alert.safe_details); return { error: null }; });
    asked.mockReset();
    open.mockImplementation(async () => {
      const wanted = asked.mock.calls.findLast(([column]) => column === "safe_details->>difference")?.[1];
      return { data: stored.filter((saved) => saved.difference === wanted), error: null };
    });
    await daily(); await daily();
    expect(stored).toEqual([expect.objectContaining({ kind: "end_date", in_hone: "none", in_stripe: "May 18, 2033" })]);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  describe("when the store fails", () => {
    type Saved = { id: string; event: string; safe_details: Record<string, string> };
    const many = Array.from({ length: 330 }, (_, i) => row({ studioId: "studio-" + i, subscription: "sub_" + i }));
    // A store in memory with the real alert code in front of it. fail decides what happens to one write or read.
    function store(saved: Saved[], fail: { read?: (n: number) => boolean; write?: (n: number) => "lost" | "saved_but_no_answer" | "hangs" | null } = {}) {
      let reads = 0, writes = 0, now = 0, most = 0;
      asked.mockReset();
      const waiting: string[] = [];
      asked.mockImplementation((column, value) => { if (column === "safe_details->>difference") waiting.push(value); });
      open.mockImplementation(async () => {
        const wanted = waiting.shift();
        if (fail.read?.(reads++)) return { data: null, error: { code: "" } };
        return { data: saved.filter((alert) => alert.safe_details.difference === wanted), error: null };
      });
      insert.mockImplementation(async (alert) => {
        most = Math.max(most, ++now);
        await Promise.resolve();
        now--;
        const how = alert.event === "subscription_differs_from_stripe" ? fail.write?.(writes++) : null;
        if (how === "hangs") return new Promise(() => undefined);
        if (how === "lost") return { error: { code: "" } };
        if (saved.some((old) => old.id === alert.id)) return { error: { code: "23505" } };
        saved.push(alert);
        return { error: how ? { code: "" } : null };
      });
      return () => most;
    }
    const about = (saved: Saved[], event = "subscription_differs_from_stripe") => saved.filter((alert) => alert.event === event);
    const mails = (event: string) => notify.mock.calls.filter(([alert]) => alert.event === event).length;
    beforeEach(() => { hone.mockResolvedValue(many); list.mockResolvedValue([]); find.mockResolvedValue(null); vi.spyOn(console, "error").mockImplementation(() => undefined); });

    it("330 differences are written a few at a time, each once with one email", async () => {
      const saved: Saved[] = [], most = store(saved);
      expect((await daily()).status).toBe(200);
      expect([about(saved).length, mails("subscription_differs_from_stripe"), saved.length]).toEqual([330, 330, 330]);
      expect(most()).toBeLessThanOrEqual(5);
    });
    it("a write that fails once is written on the second try, once and with one email, and an operator hears that some emails may be missing", async () => {
      const saved: Saved[] = [];
      store(saved, { write: (n) => (n === 7 || n === 8 || n === 9 ? "lost" : null) });
      expect((await daily("cron", 65_000)).status).toBe(200);
      expect([about(saved).length, mails("subscription_differs_from_stripe"), mails("subscription_alerts_incomplete")]).toEqual([330, 330, 1]);
    });
    it("a write that was saved without an answer makes no second alert, and the operator hears of the missing email", async () => {
      const saved: Saved[] = [];
      store(saved, { write: (n) => (n === 7 ? "saved_but_no_answer" : null) });
      expect((await daily("cron", 65_000)).status).toBe(200);
      expect([about(saved).length, mails("subscription_differs_from_stripe"), mails("subscription_alerts_incomplete")]).toEqual([330, 329, 1]);
    });
    it("what stays unsaved is a 503 that reaches an operator, and the next day writes only that", async () => {
      const saved: Saved[] = [];
      hone.mockResolvedValue(many.slice(0, 3));
      store(saved, { write: (n) => (n === 0 || n === 3 ? "lost" : null) });
      expect((await daily("cron", 65_000)).status).toBe(503);
      expect([about(saved).length, about(saved, "subscription_alerts_incomplete").length, mails("subscription_alerts_incomplete")]).toEqual([2, 1, 1]);
      notify.mockClear();
      store(saved);
      vi.setSystemTime(Date.now() + 86_400_000);
      expect((await daily()).status).toBe(200);
      expect([about(saved).length, mails("subscription_differs_from_stripe"), notify.mock.calls.length]).toEqual([3, 1, 1]);
    });
    it("a database that never answers ends within the job's own time, and an operator hears of it", async () => {
      const saved: Saved[] = [];
      store(saved, { write: () => "hangs" });
      const answer = daily("cron", 110_000);
      expect((await answer).status).toBe(503);
      expect([about(saved).length, mails("subscription_alerts_incomplete")]).toEqual([0, 1]);
    });
    it("an open alert that cannot be read is not written a second time on the next day", async () => {
      const saved: Saved[] = [];
      hone.mockResolvedValue(many.slice(0, 1));
      store(saved);
      await daily();
      notify.mockClear();
      store(saved, { read: () => true });
      vi.setSystemTime(Date.now() + 86_400_000);
      expect((await daily("cron", 65_000)).status).toBe(503);
      expect([about(saved).length, mails("subscription_differs_from_stripe"), mails("subscription_alerts_incomplete")]).toEqual([1, 0, 1]);
    });
  });

  it("a comparison that Stripe never answers gives up before the host stops it, and says so", async () => {
    hone.mockResolvedValue([row()]); list.mockReturnValue(new Promise(() => undefined)); insert.mockResolvedValue({ error: null });
    expect((await daily("cron", 240_000)).status).toBe(503);
    expect(insert.mock.calls.map(([alert]) => alert.event)).toEqual(["subscription_compare_failed"]);
  });

  it("a comparison that could not finish is an alert and not a pass", async () => {
    hone.mockResolvedValue(null); list.mockResolvedValue([]); insert.mockResolvedValue({ error: null });
    expect((await daily()).status).toBe(503);
    expect(insert.mock.calls.map(([alert]) => alert.event)).toEqual(["subscription_compare_failed"]);
  });

  it("refuses a request without the secret and reads nothing", async () => {
    expect((await daily("wrong")).status).toBe(401);
    expect(list).not.toHaveBeenCalled();
  });
});
