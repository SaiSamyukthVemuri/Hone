import { beforeEach, describe, expect, it, vi } from "vitest";

// The application before 0506 is applied: the reads fail the way PostgREST reports a missing table, function or column.
const state = vi.hoisted(() => ({ error: null as { code: string; message: string } | null, rpc: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "p-1", role: "owner" }, studio: { id: "s-1", name: "Synthetic Studio" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: state.rpc,
    from: (table: string) => {
      const answer = () => ({ data: null, error: state.error ?? { code: "PGRST205", message: `Could not find the table 'public.${table}' in the schema cache` } });
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "order", "limit"]) q[m] = () => q;
      q.maybeSingle = async () => answer();
      q.then = (resolve: (v: unknown) => unknown) => resolve(answer());
      return q;
    },
  }),
}));
const storage = vi.hoisted(() => ({ upload: vi.fn(), remove: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ storage: { from: () => storage } }) }));

const store = await import("@/lib/email/templates-store");
const editor = await import("@/app/(app)/settings/messages/email-templates/editor-actions");
const logo = await import("@/app/(app)/settings/messages/email-templates/logo-actions");
const { TEMPLATES } = await import("@/lib/email/render/registry");

const READS = [
  () => store.loadStudioBranding("s-1"),
  () => store.loadTemplateState("s-1", "appointment_reminder"),
  () => store.loadBrandingHistory("s-1"),
];

beforeEach(() => {
  state.error = null;
  state.rpc.mockReset().mockImplementation(async (fn: string) => ({ data: null, error: { code: "PGRST202", message: `Could not find the function public.${fn} in the schema cache` } }));
  storage.upload.mockReset().mockResolvedValue({ data: null, error: { message: "Bucket not found" } });
  storage.remove.mockReset().mockResolvedValue({ error: null });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("before 0506 is applied, the template store", () => {
  it("names the missing tables as not set up, for every read the editor makes", async () => {
    for (const read of READS) await expect(read()).rejects.toBeInstanceOf(store.EmailTemplatesNotSetUpError);
  });

  it("keeps every other read failure an ordinary failure", async () => {
    state.error = { code: "57014", message: "canceling statement due to statement timeout" };
    for (const read of READS) {
      const error = await read().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(store.EmailTemplatesNotSetUpError);
    }
  });
});

describe("before 0506 is applied, the editor's commands", () => {
  it("each refuses with a plain result and throws nothing", async () => {
    const content = TEMPLATES.appointment_reminder.defaultContent();
    const failed = { ok: false, reason: "failed" };
    const templateKey = "appointment_reminder";
    expect(await editor.saveBrandingAction({ expectedRevision: 0, branding: {} })).toEqual(failed);
    expect(await editor.saveTemplateDraftAction({ templateKey, expectedDraftVersion: 0, expectedPublishedVersion: 0, content, override: null })).toEqual(failed);
    expect(await editor.publishTemplateDraftAction({ templateKey, draftVersion: 1, publishedVersion: 0, brandingRevision: 0 })).toEqual(failed);
    expect(await editor.discardTemplateDraftAction({ templateKey, draftVersion: 1, brandingRevision: 0 })).toEqual(failed);
    expect(await editor.restoreTemplateDefaultAction({ templateKey, publishedVersion: 1 })).toEqual(failed);
    expect(await editor.revertTemplateAction({ templateKey, versionId: "6f1c2a7e-3b4d-4c5e-8f9a-0b1c2d3e4f50", publishedVersion: 1 })).toEqual(failed);
    expect(state.rpc).toHaveBeenCalledTimes(5);
  });

  it("a logo upload or removal is refused too, with or without the bucket", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const form = () => { const f = new FormData(); f.set("expectedRevision", "0"); f.set("logo", new Blob([png], { type: "image/png" })); return f; };
    expect(await logo.uploadEmailLogoAction(form())).toEqual({ ok: false, reason: "failed" });
    storage.upload.mockResolvedValue({ data: {}, error: null });
    expect(await logo.uploadEmailLogoAction(form())).toEqual({ ok: false, reason: "failed" });
    expect(storage.remove).toHaveBeenCalledTimes(1);
    expect(await logo.removeEmailLogoAction({ expectedRevision: 1 })).toEqual({ ok: false, reason: "failed" });
  });
});
