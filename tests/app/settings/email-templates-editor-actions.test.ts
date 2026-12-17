import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ getCurrentPractitionerWithStudio: vi.fn() }));
const db = vi.hoisted(() => ({ rpc: vi.fn(), maybeSingle: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: queries.getCurrentPractitionerWithStudio }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: db.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: db.maybeSingle }) }) }),
  }),
}));

import {
  discardTemplateDraftAction,
  publishTemplateDraftAction,
  restoreTemplateDefaultAction,
  revertTemplateAction,
  saveBrandingAction,
  saveTemplateDraftAction,
} from "@/app/(app)/settings/messages/email-templates/editor-actions";
import { TEMPLATES } from "@/lib/email/render/registry";

const owner = { practitioner: { id: "p-1", role: "owner" }, studio: { id: "s-1", name: "Synthetic Studio" } };
const content = () => TEMPLATES.appointment_reminder.defaultContent();
const VERSION_ID = "6f1c2a7e-3b4d-4c5e-8f9a-0b1c2d3e4f50";

beforeEach(() => {
  vi.clearAllMocks();
  queries.getCurrentPractitionerWithStudio.mockResolvedValue(owner);
  db.rpc.mockResolvedValue({ data: {}, error: null });
  db.maybeSingle.mockResolvedValue({ data: { logo_path: "studio/x/kept-logo-path-0001.png", draft_settings: null, draft_logo_path: null }, error: null });
});

const every = () => [
  () => saveBrandingAction({ expectedRevision: 0, branding: { designKey: "minimal" } }),
  () => saveTemplateDraftAction({ templateKey: "appointment_reminder", expectedDraftVersion: 0, expectedPublishedVersion: 0, content: content(), override: null }),
  () => publishTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: 1, publishedVersion: 0, brandingRevision: 2 }),
  () => discardTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: 1, brandingRevision: 2 }),
  () => restoreTemplateDefaultAction({ templateKey: "appointment_reminder", publishedVersion: 1 }),
  () => revertTemplateAction({ templateKey: "appointment_reminder", versionId: VERSION_ID, publishedVersion: 2 }),
];

describe("email template editor actions", () => {
  it("each one calls its own command for the signed-in owner's studio", async () => {
    const names: string[] = [];
    for (const act of every()) {
      expect(await act()).toEqual({ ok: true });
      names.push(db.rpc.mock.calls.at(-1)![0]);
      expect(db.rpc.mock.calls.at(-1)![1].p_studio_id).toBe("s-1");
    }
    expect(names).toEqual([
      "save_studio_email_branding",
      "save_email_template_draft",
      "publish_email_template_draft",
      "discard_email_template_draft",
      "restore_email_template_default",
      "revert_email_template",
    ]);
  });

  it("refuses a practitioner before any database call", async () => {
    queries.getCurrentPractitionerWithStudio.mockResolvedValue({ ...owner, practitioner: { id: "p-2", role: "practitioner" } });
    for (const act of every()) expect(await act()).toEqual({ ok: false, reason: "not_owner" });
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.maybeSingle).not.toHaveBeenCalled();
  });

  it("keeps the stored logo when branding is saved; the browser cannot set a logo path", async () => {
    await saveBrandingAction({ expectedRevision: 3, branding: { designKey: "minimal" } });
    expect(db.rpc).toHaveBeenCalledWith("save_studio_email_branding", {
      p_studio_id: "s-1",
      p_expected_revision: 3,
      p_settings: { designKey: "minimal" },
      p_logo_path: "studio/x/kept-logo-path-0001.png",
    });
    expect(await saveBrandingAction({ expectedRevision: 3, branding: { logoUrl: "https://evil.example/x.png" } })).toEqual({ ok: false, reason: "invalid" });
  });

  it("returns the revision the branding save produced, so the editor's next save is not refused as stale", async () => {
    db.rpc.mockResolvedValue({ data: { studio_id: "s-1", revision: 7 }, error: null });
    expect(await saveBrandingAction({ expectedRevision: 6, branding: { designKey: "minimal" } })).toEqual({ ok: true, revision: 7 });
  });

  it("while a branding draft exists, saving keeps the draft's logo, not the published one", async () => {
    db.maybeSingle.mockResolvedValue({ data: { logo_path: "studio/x/published-logo-0001.png", draft_settings: {}, draft_logo_path: null }, error: null });
    await saveBrandingAction({ expectedRevision: 4, branding: { designKey: "classic" } });
    expect(db.rpc.mock.calls.at(-1)![1].p_logo_path).toBeNull();
  });

  it("publish and discard pass the branding revision, so one action applies or drops both drafts", async () => {
    await publishTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: 0, publishedVersion: 3, brandingRevision: 7 });
    expect(db.rpc).toHaveBeenLastCalledWith("publish_email_template_draft", {
      p_studio_id: "s-1", p_template_key: "appointment_reminder", p_expected_draft_version: 0, p_expected_published_version: 3, p_expected_branding_revision: 7,
    });
    await discardTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: 0, brandingRevision: 7 });
    expect(db.rpc).toHaveBeenLastCalledWith("discard_email_template_draft", {
      p_studio_id: "s-1", p_template_key: "appointment_reminder", p_expected_draft_version: 0, p_expected_branding_revision: 7,
    });
  });

  it("never sends content that does not parse or render to the database", async () => {
    const bad = [
      { ...content(), subject: [{ type: "field", key: "client.firstName" }] },
      { ...content(), sections: [] },
      "<script>alert(1)</script>",
    ];
    for (const c of bad) {
      expect(await saveTemplateDraftAction({ templateKey: "appointment_reminder", expectedDraftVersion: 0, expectedPublishedVersion: 0, content: c, override: null })).toEqual({ ok: false, reason: "invalid" });
    }
    expect(await saveTemplateDraftAction({ templateKey: "nope", expectedDraftVersion: 0, expectedPublishedVersion: 0, content: content(), override: null })).toEqual({ ok: false, reason: "invalid" });
    expect(await revertTemplateAction({ templateKey: "appointment_reminder", versionId: "not-a-uuid", publishedVersion: 1 })).toEqual({ ok: false, reason: "invalid" });
    expect(await publishTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: -1, publishedVersion: 0, brandingRevision: 0 })).toEqual({ ok: false, reason: "invalid" });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("reports a stale tab and a database refusal plainly", async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: "HN409", message: "changed" } });
    expect(await publishTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: 2, publishedVersion: 1, brandingRevision: 3 })).toEqual({ ok: false, reason: "stale" });
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: "42501", message: "no" } });
    expect(await publishTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: 2, publishedVersion: 1, brandingRevision: 3 })).toEqual({ ok: false, reason: "not_owner" });
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: "XX000", message: "boom" } });
    expect(await publishTemplateDraftAction({ templateKey: "appointment_reminder", draftVersion: 2, publishedVersion: 1, brandingRevision: 3 })).toEqual({ ok: false, reason: "failed" });
  });
});
