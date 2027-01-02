import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  updates: [] as Record<string, unknown>[],
  redirects: [] as string[],
  currentTimezone: "Asia/Kolkata" as string,
  createdAt: undefined as string | undefined,
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { role: "owner" },
    studio: { id: "s1", slug: "willow-studio", timezone: state.currentTimezone, created_at: state.createdAt },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      update: (row: Record<string, unknown>) => {
        state.updates.push(row);
        return { eq: async () => ({ error: null }) };
      },
    }),
  }),
}));
function form(timezone: string | null): FormData {
  const f = new FormData();
  f.set("view", "window");
  if (timezone !== null) f.set("timezone", timezone);
  f.set("default_appointment_duration_minutes", "60");
  f.set("buffer_minutes", "15");
  f.set("public_booking_horizon_months", "3");
  return f;
}
async function submit(timezone: string | null): Promise<string> {
  const { updateStudioBookingPrefsAction } = await import("@/app/(app)/settings/booking/actions");
  await expect(updateStudioBookingPrefsAction(form(timezone))).rejects.toThrow("NEXT_REDIRECT");
  expect(state.redirects).toHaveLength(1);
  return state.redirects[0];
}
beforeEach(() => {
  state.updates.length = 0;
  state.redirects.length = 0;
  state.currentTimezone = "Asia/Kolkata";
  state.createdAt = undefined;
});
describe("the booking-window timezone field", () => {
  it("refuses a blank timezone and writes nothing, rather than resetting the studio to a default zone", async () => {
    expect(await submit("  ")).toBe("/settings/booking/window?error=timezone_required");
    expect(state.updates).toEqual([]);
  });
  it("refuses a name outside the IANA picker list and writes nothing", async () => {
    for (const timezone of ["Mars/Phobos", "america/toronto", "EST"]) {
      state.redirects.length = 0;
      expect(await submit(timezone)).toBe("/settings/booking/window?error=timezone_invalid");
    }
    expect(state.updates).toEqual([]);
  });
  it("saves an explicitly chosen non-Toronto zone exactly as chosen", async () => {
    expect(await submit("Pacific/Auckland")).toBe("/settings/booking/window?saved=1");
    expect(state.updates).toHaveLength(1);
    expect(state.updates[0].timezone).toBe("Pacific/Auckland");
  });
  it("keeps a stored zone that is not in the picker list when the owner saves other fields", async () => {
    state.currentTimezone = "US/Eastern";
    expect(await submit("US/Eastern")).toBe("/settings/booking/window?saved=1");
    expect(state.updates[0].timezone).toBe("US/Eastern");
  });
  it("refuses a move to a zone on hold for a new studio only (HON-268)", async () => {
    state.createdAt = "2027-01-05T10:00:00+00:00";
    expect(await submit("America/Vancouver")).toBe("/settings/booking/window?error=timezone_held");
    expect(state.updates).toEqual([]);
  });
  it("lets an existing studio save a zone on hold, and a new one keep the zone it has", async () => {
    state.createdAt = "2026-10-01T10:00:00+00:00";
    expect(await submit("America/Vancouver")).toBe("/settings/booking/window?saved=1");
    state.redirects.length = 0;
    state.createdAt = "2027-01-05T10:00:00+00:00";
    state.currentTimezone = "America/Vancouver";
    expect(await submit("America/Vancouver")).toBe("/settings/booking/window?saved=1");
    expect(state.updates).toHaveLength(2);
  });
  it("leaves the timezone alone when the form does not carry the field", async () => {
    expect(await submit(null)).toBe("/settings/booking/window?saved=1");
    expect(state.updates[0]).not.toHaveProperty("timezone");
  });
});
