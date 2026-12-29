import { beforeEach, describe, expect, it, vi } from "vitest";

// saveStudioDetailsAction: owner-only (the onboarding owner gate), names trimmed and 1 to 100 characters, studio name
// written to the owner's own studio, owner name through the governed own-profile command (0178).
const S = vi.hoisted(() => ({
  role: "owner",
  v2: true,
  updates: [] as { table: string; values: Record<string, unknown>; id: unknown }[],
  rpcs: [] as { fn: string; args: Record<string, unknown> }[],
  failUpdate: false,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: () => undefined }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "p1", role: S.role, user_id: "u1" },
    studio: { id: "s1", onboarding_v2_enabled: S.v2 },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => ({
        eq: async (_c: string, id: unknown) => {
          S.updates.push({ table, values, id });
          return { error: S.failUpdate ? { message: "x" } : null };
        },
      }),
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      S.rpcs.push({ fn, args });
      return { data: "p1", error: null };
    },
  }),
}));
import { saveStudioDetailsAction } from "@/app/(app)/dashboard/onboarding-actions";

beforeEach(() => {
  S.role = "owner";
  S.v2 = true;
  S.updates = [];
  S.rpcs = [];
  S.failUpdate = false;
});

describe("saveStudioDetailsAction", () => {
  it("saves the studio name and the owner's own name", async () => {
    expect(await saveStudioDetailsAction("  Twin Laser Room ", " Twin Owner ")).toEqual({ ok: true });
    expect(S.updates).toEqual([{ table: "studios", values: { name: "Twin Laser Room" }, id: "s1" }]);
    expect(S.rpcs).toEqual([
      { fn: "update_own_practitioner_profile", args: { p_studio_id: "s1", p_display_name: "Twin Owner", p_color: null } },
    ]);
  });

  it("saves the public address only when the owner changed it, and can clear it", async () => {
    for (const [address, saved] of [[" 1 Main St, Ottawa ", "1 Main St, Ottawa"], [" ", null]] as const) {
      S.updates = [];
      expect(await saveStudioDetailsAction("A", "B", address)).toEqual({ ok: true });
      expect(S.updates[0].values).toEqual({ name: "A", address: saved });
    }
    S.updates = [];
    expect((await saveStudioDetailsAction("A", "B", "x".repeat(301))).ok).toBe(false);
    expect(S.updates).toEqual([]);
  });

  it("refuses a non-owner or a studio outside the onboarding flow, writing nothing", async () => {
    S.role = "practitioner";
    expect((await saveStudioDetailsAction("A", "B")).ok).toBe(false);
    S.role = "owner";
    S.v2 = false;
    expect((await saveStudioDetailsAction("A", "B")).ok).toBe(false);
    expect(S.updates).toEqual([]);
    expect(S.rpcs).toEqual([]);
  });

  it("refuses blank or over-long names, writing nothing", async () => {
    for (const [studio, owner] of [[" ", "B"], ["A", ""], ["x".repeat(101), "B"], ["A", "y".repeat(101)]]) {
      expect((await saveStudioDetailsAction(studio, owner)).ok).toBe(false);
    }
    expect(S.updates).toEqual([]);
  });

  it("rejects a reserved name before either write", async () => {
    expect(await saveStudioDetailsAction("  HoNe Support ", "Robin")).toEqual({ ok: false, error: "reserved_name" });
    expect(S.updates).toEqual([]);
    expect(S.rpcs).toEqual([]);
  });

  it("reports a failed write as not saved", async () => {
    S.failUpdate = true;
    expect((await saveStudioDetailsAction("A", "B")).ok).toBe(false);
  });
});
