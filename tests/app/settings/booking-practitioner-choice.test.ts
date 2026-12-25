// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  role: "owner" as string,
  updates: [] as { row: Record<string, unknown>; id: unknown }[],
  redirects: [] as string[],
  error: null as null | { code: string; message: string },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error("NEXT_REDIRECT");
  },
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { role: state.role },
    studio: { id: "studio-a", slug: "synthetic-studio", timezone: "UTC" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      expect(table).toBe("studios");
      return {
        update: (row: Record<string, unknown>) => ({
          eq: async (_col: string, id: unknown) => {
            state.updates.push({ row, id });
            return { error: state.error };
          },
        }),
      };
    },
  }),
}));

async function save(on: boolean): Promise<string> {
  const { updatePublicPractitionerChoiceAction } = await import("@/app/(app)/settings/booking/actions");
  const form = new FormData();
  if (on) form.set("public_practitioner_choice_enabled", "on");
  await expect(updatePublicPractitionerChoiceAction(form)).rejects.toThrow("NEXT_REDIRECT");
  expect(state.redirects).toHaveLength(1);
  return state.redirects[0]!;
}

beforeEach(() => {
  state.role = "owner";
  state.updates.length = 0;
  state.redirects.length = 0;
  state.error = null;
});

describe("updatePublicPractitionerChoiceAction", () => {
  it("an owner turns the choice on for their own studio", async () => {
    expect(await save(true)).toBe("/settings/booking/link?saved=1");
    expect(state.updates).toEqual([{ row: { public_practitioner_choice_enabled: true }, id: "studio-a" }]);
  });

  it("an unticked box turns it off", async () => {
    expect(await save(false)).toBe("/settings/booking/link?saved=1");
    expect(state.updates).toEqual([{ row: { public_practitioner_choice_enabled: false }, id: "studio-a" }]);
  });

  it("a practitioner who is not the owner is refused and nothing is written", async () => {
    state.role = "practitioner";
    expect(await save(true)).toBe("/settings/booking/link?error=not_owner");
    expect(state.updates).toEqual([]);
  });

  it("a refused write reports a save failure and logs only the error code", async () => {
    state.error = { code: "42501", message: "synthetic detail that must not be logged" };
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await save(true)).toBe("/settings/booking/link?error=practitioner_choice_save_failed");
    const logged = log.mock.calls.map((c) => String(c[0])).join("\n");
    log.mockRestore();
    expect(logged).toContain("practitioner_choice_update_failed");
    expect(logged).not.toContain("synthetic detail");
  });
});

describe("the practitioner choice setting", () => {
  async function render(props: {
    enabled: boolean;
    capacityEnabled: boolean;
    capacityBookingEnabled: boolean;
    bookingStepsEnabled: boolean;
  }) {
    const { PractitionerChoiceSetting } = await import("@/app/(app)/settings/booking/PractitionerChoiceSetting");
    return renderToStaticMarkup(createElement(PractitionerChoiceSetting, props));
  }
  const base = { enabled: false, capacityEnabled: false, capacityBookingEnabled: false, bookingStepsEnabled: true };

  it("is off unless the studio turned it on, and says who is listed", async () => {
    const off = await render(base);
    expect(off).toContain("Let clients choose a practitioner");
    expect(off).not.toMatch(/checked/);
    expect(off).toContain("email addresses are never shown");
    expect(await render({ ...base, enabled: true })).toMatch(/checked/);
  });

  it("says the choice is not offered while practitioner booking is paused", async () => {
    const paused = await render({ ...base, enabled: true, capacityEnabled: true, capacityBookingEnabled: false });
    expect(paused).toContain("Practitioner booking is paused for your studio");
    expect(await render({ ...base, capacityEnabled: true, capacityBookingEnabled: true })).not.toContain("paused");
    expect(await render(base)).not.toContain("paused");
  });

  it("says the booking page does not offer it yet without the new booking steps", async () => {
    expect(await render({ ...base, bookingStepsEnabled: false })).toContain("Your booking page doesn");
    expect(await render(base)).not.toContain("Your booking page doesn");
  });
});
