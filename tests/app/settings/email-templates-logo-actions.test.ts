import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({ getCurrentPractitionerWithStudio: vi.fn() }));
const db = vi.hoisted(() => ({ rpc: vi.fn(), maybeSingle: vi.fn(), history: vi.fn() }));
const storage = vi.hoisted(() => ({ upload: vi.fn(), remove: vi.fn(), from: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: queries.getCurrentPractitionerWithStudio }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: db.rpc,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: db.maybeSingle, eq: () => ({ limit: db.history }) }) }) }),
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ storage: { from: (b: string) => (storage.from(b), { upload: storage.upload, remove: storage.remove }) } }),
}));

import { removeEmailLogoAction, uploadEmailLogoAction } from "@/app/(app)/settings/messages/email-templates/logo-actions";

const STUDIO = "0c4f2d1e-7a6b-4c3d-9e8f-1a2b3c4d5e6f";
const owner = { practitioner: { id: "p-1", role: "owner" }, studio: { id: STUDIO, name: "Synthetic Studio" } };
const OLD = `studio/${STUDIO}/previous-logo-0000000000.png`;
const DRAFT = `studio/${STUDIO}/unpublished-draft-00000.png`;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const form = (bytes: Uint8Array<ArrayBuffer>, rev = 2, type = "image/png") => {
  const f = new FormData();
  f.set("logo", new Blob([bytes], { type }));
  f.set("expectedRevision", String(rev));
  return f;
};

beforeEach(() => {
  vi.clearAllMocks();
  queries.getCurrentPractitionerWithStudio.mockResolvedValue(owner);
  db.maybeSingle.mockResolvedValue({ data: { settings: { designKey: "minimal" }, logo_path: OLD, draft_settings: null, draft_logo_path: null }, error: null });
  db.history.mockResolvedValue({ data: [], error: null });
  db.rpc.mockResolvedValue({ data: {}, error: null });
  storage.upload.mockResolvedValue({ data: {}, error: null });
  storage.remove.mockResolvedValue({ data: [], error: null });
});

describe("email logo actions", () => {
  it("stores a PNG under the studio's own prefix as a branding draft, and never deletes the published logo", async () => {
    expect(await uploadEmailLogoAction(form(PNG))).toEqual({ ok: true });
    expect(storage.from).toHaveBeenCalledWith("studio-email-assets");
    const path = storage.upload.mock.calls[0][0] as string;
    expect(path).toMatch(new RegExp(`^studio/${STUDIO}/[A-Za-z0-9_-]{24}\\.png$`));
    expect(storage.upload.mock.calls[0][2]).toEqual({ contentType: "image/png", upsert: false });
    expect(db.rpc).toHaveBeenCalledWith("save_studio_email_branding", {
      p_studio_id: STUDIO,
      p_expected_revision: 2,
      p_settings: { designKey: "minimal" },
      p_logo_path: path,
    });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("replacing an unpublished draft logo keeps the draft's settings and removes only that draft logo", async () => {
    db.maybeSingle.mockResolvedValue({ data: { settings: {}, logo_path: OLD, draft_settings: { designKey: "classic" }, draft_logo_path: DRAFT }, error: null });
    expect(await uploadEmailLogoAction(form(PNG))).toEqual({ ok: true });
    expect(db.rpc.mock.calls[0][1].p_settings).toEqual({ designKey: "classic" });
    expect(storage.remove).toHaveBeenCalledWith([DRAFT]);
    storage.remove.mockClear();
    db.history.mockResolvedValue({ data: [{ revision: 4 }], error: null });
    expect(await uploadEmailLogoAction(form(PNG))).toEqual({ ok: true });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it("judges the file by its bytes, not its declared type", async () => {
    const svg = new Uint8Array(new TextEncoder().encode("<svg onload=alert(1)>"));
    expect(await uploadEmailLogoAction(form(svg, 2, "image/png"))).toEqual({ ok: false, reason: "invalid" });
    expect(await uploadEmailLogoAction(form(new Uint8Array(1024 * 1024 + 1).fill(0xff)))).toEqual({ ok: false, reason: "too_large" });
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it("refuses a practitioner before any storage or database call", async () => {
    queries.getCurrentPractitionerWithStudio.mockResolvedValue({ ...owner, practitioner: { id: "p-2", role: "practitioner" } });
    expect(await uploadEmailLogoAction(form(PNG))).toEqual({ ok: false, reason: "not_owner" });
    expect(await removeEmailLogoAction({ expectedRevision: 2 })).toEqual({ ok: false, reason: "not_owner" });
    expect(storage.upload).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("a stale tab leaves no orphan: the new object is removed and the old one kept", async () => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code: "HN409", message: "changed" } });
    expect(await uploadEmailLogoAction(form(PNG))).toEqual({ ok: false, reason: "stale" });
    const path = storage.upload.mock.calls[0][0];
    expect(storage.remove).toHaveBeenCalledTimes(1);
    expect(storage.remove).toHaveBeenCalledWith([path]);
  });

  it("removing clears the draft path and deletes only an unpublished logo under the studio's own prefix", async () => {
    expect(await removeEmailLogoAction({ expectedRevision: 2 })).toEqual({ ok: true });
    expect(db.rpc.mock.calls[0][1].p_logo_path).toBeNull();
    expect(storage.remove).not.toHaveBeenCalled();
    db.maybeSingle.mockResolvedValue({ data: { settings: {}, logo_path: OLD, draft_settings: {}, draft_logo_path: DRAFT }, error: null });
    await removeEmailLogoAction({ expectedRevision: 3 });
    expect(storage.remove).toHaveBeenCalledWith([DRAFT]);
    storage.remove.mockClear();
    db.maybeSingle.mockResolvedValue({ data: { settings: {}, logo_path: null, draft_settings: {}, draft_logo_path: "studio/another-studio/x.png" }, error: null });
    await removeEmailLogoAction({ expectedRevision: 4 });
    expect(storage.remove).not.toHaveBeenCalled();
  });
});
