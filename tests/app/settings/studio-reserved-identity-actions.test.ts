import { beforeEach, describe, expect, it, vi } from "vitest";

// AUD1878-04: the owner's own settings forms refuse a Hone booking link or a Hone studio name with a clear
// sentence, before the database rule (0436) would refuse it with a generic failure.

vi.mock("server-only", () => ({}));
const state = vi.hoisted(() => ({
  writes: [] as Array<Record<string, unknown>>,
  redirects: [] as string[],
  error: null as { code?: string; message: string } | null,
  currentSlug: "willow-studio" as string | null,
  currentName: "Willow Studio" as string,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    state.redirects.push(url);
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { role: "owner" },
    studio: { id: "s1", slug: state.currentSlug, name: state.currentName },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => ({
      update: (values: Record<string, unknown>) => ({
        eq: async () => {
          state.writes.push(values);
          return { error: state.error };
        },
      }),
    }),
  }),
}));
vi.mock("@/lib/booking/client-self-service-form", () => ({ parseClientSelfServiceForm: vi.fn() }));

beforeEach(() => {
  state.writes.length = 0;
  state.redirects.length = 0;
  state.error = null;
  state.currentSlug = "willow-studio";
  state.currentName = "Willow Studio";
});

async function saveSlug(slug: string): Promise<string> {
  const { updateStudioBookingPrefsAction } = await import("@/app/(app)/settings/booking/actions");
  const f = new FormData();
  f.set("slug", slug);
  await expect(updateStudioBookingPrefsAction(f)).rejects.toThrow("NEXT_REDIRECT");
  return state.redirects[0];
}

async function saveName(name: string, legalEntityName?: string) {
  const { updateStudioAction } = await import("@/app/(app)/settings/studio/actions");
  const f = new FormData();
  f.set("name", name);
  if (legalEntityName !== undefined) f.set("legal_entity_name", legalEntityName);
  return updateStudioAction(f);
}

describe("booking link settings", () => {
  it.each(["hone", "support", "security", "official", "billing", "www", "hone-help"])(
    "refuses the reserved link %s and writes nothing",
    async (slug) => {
      expect(await saveSlug(slug)).toBe("/settings/booking?error=slug_reserved");
      expect(state.writes).toHaveLength(0);
    },
  );

  it("keeps a studio's existing link when it is saved unchanged", async () => {
    state.currentSlug = "hone-demo";
    expect(await saveSlug("hone-demo")).toBe("/settings/booking?saved=1");
  });

  it("maps the database's reserved-slug refusal to the reserved sentence", async () => {
    state.error = { code: "23514", message: "studio_slug_reserved" };
    expect(await saveSlug("willow-two")).toBe("/settings/booking?error=slug_reserved");
  });

  it("CONTROL: an ordinary link is saved", async () => {
    expect(await saveSlug("willow-two")).toBe("/settings/booking?saved=1");
    expect(state.writes).toEqual([{ slug: "willow-two" }]);
  });
});

describe("studio details", () => {
  it.each(["Hone", "Hone Support", "HONE Billing"])("refuses the name %j and writes nothing", async (name) => {
    const r = await saveName(name);
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/can't start with Hone/i) });
    expect(state.writes).toHaveLength(0);
  });

  it("maps the database's reserved-name refusal to the same sentence", async () => {
    state.error = { code: "23514", message: "studio_name_reserved" };
    const r = await saveName("Willow");
    expect(r).toEqual({ ok: false, error: expect.stringMatching(/can't start with Hone/i) });
  });

  it("a studio whose name already reads as Hone's (from before 0436) can still save its other details unchanged", async () => {
    state.currentName = "Hone Physio";
    expect(await saveName("Hone Physio", "Physio Ltd")).toEqual({ ok: true });
    expect(state.writes).toEqual([{ name: "Hone Physio", legal_entity_name: "Physio Ltd" }]);
  });

  it("CONTROL: that studio is still refused when it changes its name to another Hone name", async () => {
    state.currentName = "Hone Physio";
    expect(await saveName("Hone Support")).toEqual({ ok: false, error: expect.stringMatching(/can't start with Hone/i) });
    expect(state.writes).toHaveLength(0);
  });

  it("CONTROL: an ordinary name is saved", async () => {
    expect(await saveName("Honest Physio")).toEqual({ ok: true });
    expect(state.writes).toEqual([{ name: "Honest Physio", legal_entity_name: null }]);
  });
});
