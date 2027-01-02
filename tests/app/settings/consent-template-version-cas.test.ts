import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ currentVersion: 3, formType: "general", signed: [] as { id: string }[] | null, updateMatches: true, updates: [] as Record<string, unknown>[], filters: [] as [string, unknown][], dbError: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: "owner", active: true }, studio: { id: "studio-1" } }) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table === "client_consent_signatures") return { select: () => ({ eq: () => ({ eq: () => ({ limit: async () => ({ data: state.signed, error: state.signed ? null : { code: "57014" } }) }) }) }) };
      const q: Record<string, unknown> = {};
      q.select = (cols?: string) => {
        if (cols === "version, form_type") return { eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { version: state.currentVersion, form_type: state.formType } }) }) }) };
        return Promise.resolve({ data: state.updateMatches ? [{ id: "t1" }] : [], error: state.dbError });
      };
      q.update = (patch: Record<string, unknown>) => {
        state.updates.push(patch);
        const chain: Record<string, unknown> = {};
        chain.eq = (col: string, val: unknown) => {
          state.filters.push([col, val]);
          return chain;
        };
        chain.select = q.select;
        return chain;
      };
      return q;
    },
  }),
}));
const form = (over: Record<string, string> = {}) => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ id: "t1", title: "Title", description: "", body: "Body text", form_type: "general", ...over })) f.set(k, v);
  return f;
};
beforeEach(() => {
  state.currentVersion = 3;
  state.formType = "general";
  state.signed = [];
  state.updateMatches = true;
  state.updates = [];
  state.filters = [];
  state.dbError = null;
});
describe("updateConsentTemplateAction compares the version it read", () => {
  it("names the version it read in the update and bumps by one", async () => {
    const { updateConsentTemplateAction } = await import("@/app/(app)/settings/consent/actions");
    const r = await updateConsentTemplateAction(form());
    expect(r).toEqual({ ok: true, templateId: "t1" });
    expect(state.updates[0].version).toBe(4);
    expect(state.filters).toContainEqual(["version", 3]);
    expect(state.filters).toContainEqual(["studio_id", "studio-1"]);
  });
  it("zero rows updated (someone edited first) refuses with the reload sentence", async () => {
    state.updateMatches = false;
    const { updateConsentTemplateAction } = await import("@/app/(app)/settings/consent/actions");
    const r = await updateConsentTemplateAction(form());
    expect(r).toEqual({ ok: false, error: "Someone just edited this template. Reload to see their changes." });
  });
  it("a database error is still the generic failure, not the 'someone edited' message", async () => {
    state.dbError = { code: "57014" };
    state.updateMatches = false;
    const { updateConsentTemplateAction } = await import("@/app/(app)/settings/consent/actions");
    const r = await updateConsentTemplateAction(form());
    expect(r).toEqual({ ok: false, error: "Couldn't update the template." });
  });
});

describe("a card form keeps its type, so its signed agreements stay with the owner", () => {
  it.each(["treatment_consent", "policy_acknowledgement", "photo_consent", "general", "not a type"])("refuses to turn it into %s and writes nothing", async (form_type) => {
    state.formType = "card_authorization";
    const { updateConsentTemplateAction } = await import("@/app/(app)/settings/consent/actions");
    expect(await updateConsentTemplateAction(form({ form_type }))).toMatchObject({ ok: false, error: expect.stringContaining("Create a new form instead") });
    expect(state.updates).toEqual([]);
  });
  it.each([["already signed", [{ id: "s1" }], "Create a new card form instead"], ["not readable", null, "Nothing was changed"]])("refuses to turn another form into a card form when its signatures are %s", async (_name, signed, words) => {
    state.signed = signed;
    const { updateConsentTemplateAction } = await import("@/app/(app)/settings/consent/actions");
    expect(await updateConsentTemplateAction(form({ form_type: "card_authorization" }))).toMatchObject({ ok: false, error: expect.stringContaining(words) });
    expect(state.updates).toEqual([]);
    expect(await updateConsentTemplateAction(form())).toMatchObject({ ok: true });
  });
  it("still takes a wording edit, and another form may change type or become a card form", async () => {
    const { updateConsentTemplateAction } = await import("@/app/(app)/settings/consent/actions");
    state.formType = "card_authorization";
    expect(await updateConsentTemplateAction(form({ form_type: "card_authorization" }))).toMatchObject({ ok: true });
    state.formType = "general";
    expect(await updateConsentTemplateAction(form({ form_type: "photo_consent" }))).toMatchObject({ ok: true });
    expect(await updateConsentTemplateAction(form({ form_type: "card_authorization" }))).toMatchObject({ ok: true });
  });
});
