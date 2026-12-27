import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
import { runRounds } from "@/lib/waitlist/over-invite-run";
import type { WorkerDeps } from "@/lib/waitlist/over-invite-worker";
import type { ClaimedItem } from "@/lib/waitlist/over-invite-port";

// A queue with the claim command's guarantees (an item is handed to one caller until its lease ends; an issued item is never handed out
// again) and the issuer's (one live invitation per entry). The real commands are proved in tests/db/over-invite-batch-worker.db.test.ts;
// this pins that the run loop itself adds no second send when the 15-minute job and the daily fallback overlap.
function queue(n: number) {
  const items = Array.from({ length: n }, (_, i) => ({ id: `i${i}`, entry: `e${i}`, state: "pending" as string }));
  const live = new Set<string>();
  const admitted: string[] = [];
  const delivered: string[] = [];
  const tick = () => new Promise<void>((r) => setImmediate(r));
  const deps = (opening: WorkerDeps["mayStillSend"] = async () => "sendable"): WorkerDeps => ({
    claim: async (l) => {
      await tick();
      const got = items.filter((x) => x.state === "pending").slice(0, l.total);
      for (const x of got) x.state = "claimed";
      return { ok: true, items: got.map((x): ClaimedItem => ({ itemId: x.id, batchId: "b", studioId: "s", entryId: x.entry, actorUserId: "a", serviceId: "v", startDate: "2026-12-14", endDate: "2026-12-20", allowedWeekdays: null, ttlHours: 48 })) };
    },
    admit: async (item) => {
      await tick();
      const x = items.find((y) => y.id === item.itemId)!;
      if (x.state !== "claimed") return { ok: true, result: "batch_item_invalid" };
      if (live.has(item.entryId)) return { ok: true, result: "already_invited" };
      live.add(item.entryId);
      x.state = "issued";
      admitted.push(item.entryId);
      return { ok: true, result: "admitted", issued: { invitationId: `inv-${item.entryId}`, rawToken: "t", issuedAt: new Date(), expiresAt: new Date(), deliveryEmail: null, deliveryName: null } };
    },
    settle: async (t, o) => {
      await tick();
      const x = items.find((y) => y.id === t.itemId)!;
      if (o === "sent" && x.state === "issued") { x.state = "sent"; return { ok: true, result: "settled" }; }
      if (o === "skipped" && x.state === "claimed") { x.state = "skipped"; return { ok: true, result: "settled" }; }
      return { ok: true, result: "invalid_state" };
    },
    deliver: async (_i, entryId) => { await tick(); delivered.push(entryId); return "accepted"; },
    mayStillSend: opening,
    sleep: async () => { await tick(); },
  });
  return { items, admitted, delivered, deps };
}

describe("two batch runs at once (the 15-minute job and the daily fallback overlapping)", () => {
  it("every recipient is admitted and mailed exactly once, and a third run afterwards finds nothing to send", async () => {
    const q = queue(23);
    const [a, b] = await Promise.all([
      runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: q.deps() }),
      runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: q.deps() }),
    ]);
    expect(a.sent + b.sent).toBe(23);
    expect(a.sent).toBeGreaterThan(0);
    expect(b.sent).toBeGreaterThan(0);
    expect(q.delivered).toHaveLength(23);
    expect(new Set(q.delivered).size).toBe(23);
    expect(new Set(q.admitted).size).toBe(q.admitted.length);
    const c = await runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: q.deps() });
    expect(c).toMatchObject({ claimed: 0, sent: 0 });
    expect(q.delivered).toHaveLength(23);
  });
  it("an overlapping run that finds the opening ended skips its items for good; the other run never re-sends them", async () => {
    const q = queue(10);
    const [a, b] = await Promise.all([
      runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: q.deps(async () => "opening_expired") }),
      runRounds({ budgetMs: 40_000, mode: { mode: "background" }, deps: q.deps(async () => "opening_expired") }),
    ]);
    expect(a.sent + b.sent).toBe(0);
    expect(a.skipped + b.skipped).toBe(10);
    expect(q.items.every((x) => x.state === "skipped")).toBe(true);
    expect(q.delivered).toEqual([]);
    expect(q.admitted).toEqual([]);
  });
});
