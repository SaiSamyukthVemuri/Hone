import { beforeEach, describe, expect, it, vi } from "vitest";

// confirmStudioTimezoneAction: owner-only through the onboarding owner gate, studio taken from the session (never the
// caller), zone validated and limited to the studio's payment country, written through the owner's own client, then the
// step is marked. A studio that already finished onboarding is refused, so this is never a second timezone editor.
const S = vi.hoisted(() => ({
  role: "owner",
  v2: true,
  timezone: "America/Toronto",
  createdAt: undefined as string | undefined,
  completedAt: null as string | null,
  country: "CA" as "CA" | "US" | null,
  jurisdictionRead: "ok" as "ok" | "missing" | "read_failed",
  updates: [] as { table: string; values: Record<string, unknown>; id: unknown }[],
  advanced: [] as { studioId: string; step: string; next: string }[],
  updateError: null as { code?: string; message?: string } | null,
  switched: false,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => undefined }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => {
    if (S.switched) throw new Error("The page was opened for a different studio than the one now selected.");
    return {
    practitioner: { id: "p1", role: S.role, user_id: "u1" },
    studio: { id: "s1", onboarding_v2_enabled: S.v2, timezone: S.timezone, created_at: S.createdAt },
    };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => ({
        eq: async (_c: string, id: unknown) => {
          S.updates.push({ table, values, id });
          return { error: S.updateError };
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/billing/payment-jurisdiction-server", () => ({
  getStudioPaymentJurisdiction: async (studioId: string) => {
    expect(studioId).toBe("s1");
    if (S.jurisdictionRead !== "ok" || !S.country) return { ok: false, reason: S.jurisdictionRead === "ok" ? "missing" : S.jurisdictionRead };
    return { ok: true, jurisdiction: { country: S.country, currency: S.country === "CA" ? "cad" : "usd" } };
  },
}));
vi.mock("@/lib/onboarding/state", async (orig) => ({
  ...(await orig<typeof import("@/lib/onboarding/state")>()),
  getOnboardingRow: async () => ({ completed_at: S.completedAt, completed_steps: [], skipped_steps: [] }),
  markStepAdvanced: async (studioId: string, step: string, next: string) => {
    S.advanced.push({ studioId, step, next });
    return { ok: true };
  },
}));
import { confirmStudioTimezoneAction } from "@/app/(app)/dashboard/onboarding-actions";

beforeEach(() => {
  S.role = "owner";
  S.v2 = true;
  S.timezone = "America/Toronto";
  S.createdAt = undefined;
  S.completedAt = null;
  S.country = "CA";
  S.jurisdictionRead = "ok";
  S.updates = [];
  S.advanced = [];
  S.updateError = null;
  S.switched = false;
});

describe("confirmStudioTimezoneAction", () => {
  it("saves a zone from the studio's country to the owner's own studio and marks the step", async () => {
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: true });
    expect(S.updates).toEqual([{ table: "studios", values: { timezone: "America/Vancouver" }, id: "s1" }]);
    expect(S.advanced).toEqual([{ studioId: "s1", step: "timezone", next: "service" }]);
  });

  it("a new studio cannot choose a zone on hold, an existing one still can (HON-268)", async () => {
    S.createdAt = "2027-01-02T00:00:00+00:00";
    expect(await confirmStudioTimezoneAction("America/Edmonton")).toEqual({ ok: false, error: "timezone_held" });
    expect(S.updates).toEqual([]);
    expect(await confirmStudioTimezoneAction("America/Regina")).toEqual({ ok: true });
    S.createdAt = "2027-01-01T23:59:59+00:00";
    expect(await confirmStudioTimezoneAction("America/Edmonton")).toEqual({ ok: true });
  });

  it("confirming the zone the studio already has marks the step without rewriting it, and repeats converge", async () => {
    expect(await confirmStudioTimezoneAction("America/Toronto")).toEqual({ ok: true });
    expect(await confirmStudioTimezoneAction("America/Toronto")).toEqual({ ok: true });
    expect(S.updates).toEqual([]);
    expect(S.advanced).toEqual([
      { studioId: "s1", step: "timezone", next: "service" },
      { studioId: "s1", step: "timezone", next: "service" },
    ]);
  });

  it("refuses a non-owner and a studio outside the onboarding flow, writing nothing", async () => {
    S.role = "practitioner";
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: false, error: "not_allowed" });
    S.role = "owner";
    S.v2 = false;
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: false, error: "not_allowed" });
    expect(S.updates).toEqual([]);
    expect(S.advanced).toEqual([]);
  });

  it("refuses a studio that already finished onboarding, so it never overwrites a settled timezone", async () => {
    S.completedAt = "2026-07-21T00:00:00Z";
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: false, error: "not_allowed" });
    expect(S.updates).toEqual([]);
    expect(S.advanced).toEqual([]);
  });

  it("refuses an empty or invalid zone", async () => {
    for (const bad of ["", "  ", "Mars/Olympus", "not a zone", 42 as unknown as string]) {
      expect((await confirmStudioTimezoneAction(bad)).ok).toBe(false);
    }
    expect(S.updates).toEqual([]);
    expect(S.advanced).toEqual([]);
  });

  it("refuses a zone outside the studio's payment country", async () => {
    expect(await confirmStudioTimezoneAction("America/New_York")).toEqual({ ok: false, error: "timezone_invalid" });
    S.country = "US";
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: false, error: "timezone_invalid" });
    expect(await confirmStudioTimezoneAction("America/Chicago")).toEqual({ ok: true });
    expect(S.updates).toEqual([{ table: "studios", values: { timezone: "America/Chicago" }, id: "s1" }]);
  });

  it("a studio with no payment country may choose any valid zone", async () => {
    S.country = null;
    expect(await confirmStudioTimezoneAction("Europe/London")).toEqual({ ok: true });
    expect(S.updates).toEqual([{ table: "studios", values: { timezone: "Europe/London" }, id: "s1" }]);
  });

  it("fails closed when the payment country cannot be read", async () => {
    S.jurisdictionRead = "read_failed";
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: false, error: "save_failed" });
    expect(S.updates).toEqual([]);
  });

  it("reports a booking conflict the way booking settings do, and does not mark the step", async () => {
    S.updateError = { code: "23P01" };
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: false, error: "timezone_conflict" });
    S.updateError = { code: "XX000" };
    expect(await confirmStudioTimezoneAction("America/Vancouver")).toEqual({ ok: false, error: "save_failed" });
    expect(S.advanced).toEqual([]);
  });

  it("takes only a zone: an extra studio id from the caller is ignored", async () => {
    const call = confirmStudioTimezoneAction as unknown as (tz: string, studio: string) => Promise<unknown>;
    expect(await call("America/Vancouver", "someone-elses-studio")).toEqual({ ok: true });
    expect(S.updates.map((u) => u.id)).toEqual(["s1"]);
    expect(S.advanced.map((a) => a.studioId)).toEqual(["s1"]);
  });

  it("a tab rendered for another studio is refused by the shared resolver before anything is written", async () => {
    S.switched = true;
    await expect(confirmStudioTimezoneAction("America/Vancouver")).rejects.toThrow("different studio");
    expect(S.updates).toEqual([]);
    expect(S.advanced).toEqual([]);
  });
});
