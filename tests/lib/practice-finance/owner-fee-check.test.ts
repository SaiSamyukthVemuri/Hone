import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ calls: [] as string[], settle: async (): Promise<unknown> => undefined, read: {} as Record<string, unknown>, limits: [] as number[] }));
vi.mock("@/lib/billing/platform-fee-settlement", () => ({ checkPlatformFees: async (_now: Date, only: { deadline: number }) => { h.limits.push(only.deadline); h.calls.push("settling"); await h.settle(); h.calls.push("settled"); } }));
vi.mock("@/lib/practice-finance/stripe-records", () => ({ checkStripeForStudio: async (_s: unknown, o: { deadline: number }) => { h.limits.push(o.deadline); h.calls.push("balance"); return h.read; } }));
const { checkFeesForOwner, exportCheckProblem } = await import("@/lib/practice-finance/owner-fee-check");
const studio = { id: "studio-a", timezone: "America/Toronto" };
const done = { ok: true, complete: true, changed: 0, failure: null } as const;
beforeEach(() => { h.calls = []; h.limits = []; h.read = done; h.settle = async () => undefined; });

it("reads Stripe's balance only after Hone's fee is settled, within one deadline", async () => {
  h.settle = () => new Promise((r) => setTimeout(r, 20));
  const deadline = Date.now() + 5_000;
  expect(await checkFeesForOwner(studio, deadline)).toEqual(done);
  expect(h.calls).toEqual(["settling", "settled", "balance"]);
  expect(h.limits[0]).toBeLessThan(deadline);
  expect(h.limits[1]).toBe(deadline);
});

it("goes on to the balance when settling fails: that payment stays unknown", async () => {
  h.settle = async () => { throw new Error("api_error"); };
  expect(await checkFeesForOwner(studio, Date.now() + 5_000)).toEqual(done);
  expect(h.calls).toEqual(["settling", "balance"]);
});

it("stops waiting at the deadline, reads no balance beside a settlement that still runs, and says so", async () => {
  h.settle = () => new Promise(() => undefined);
  const started = Date.now();
  const checked = await checkFeesForOwner(studio, started + 100);
  expect(Date.now() - started).toBeLessThan(2_000);
  expect(h.calls).toEqual(["settling"]);
  expect(checked).toMatchObject({ ok: false, failure: "fees_unfinished" });
  expect(exportCheckProblem(checked)).toBe("Stripe took too long to answer, so Hone's transaction fee isn't fully checked yet. Try again in a few minutes. Nothing was exported.");
});

it("an export waits for a balance read that worked, but not for a studio without Stripe", () => {
  const failed = (failure: string) => exportCheckProblem({ ok: false, complete: false, changed: 0, failure } as never);
  for (const f of ["read_failed", "stripe_unavailable", "stripe_refused", "not_saved", "too_many_records"]) expect(failed(f)).toContain("Nothing was exported.");
  for (const f of ["no_account", "not_started"]) expect(failed(f)).toBeNull();
  expect(exportCheckProblem(done)).toBeNull();
});
