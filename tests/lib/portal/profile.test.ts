import { replayPair } from "../../helpers/replay";
import { photoScope } from "@/lib/portal/profile-photo";
import { afterEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { createClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { requirePortalSessionForAction } from "@/lib/portal/session";
import { photoCommand, validPhotoPath } from "@/lib/portal/profile-photo";
import { encodeProfileImage } from "@/lib/portal/profile-image";
import { profileRevision } from "@/lib/portal/profile-server";
import { saveProfile } from "@/app/portal/profile-actions";
import { changeProfilePhoto } from "@/app/portal/profile-photo-actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/server", () => ({ after: (task: () => void) => task() }));
vi.mock("@/lib/portal/session", () => ({ requirePortalSessionForAction: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
const session = { id:"s", clientId:"c", studioId:"org", expiresAt:"2099-01-01" };
const edits = { preferred_name:"Alex", pronouns:null, address:null, emergency_contact_name:null, emergency_contact_phone:null };
const revision = profileRevision(session, edits);

function form() {
  const data = new FormData();
  for (const [key,value] of Object.entries(edits)) data.set(key, value ?? "");
  return data;
}

function active(outcome: string | (() => string) = "saved") {
  vi.mocked(requirePortalSessionForAction).mockResolvedValue({ ok:true, session });
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).includes("rpc/")) {
      expect(JSON.parse(String(init?.body))).toEqual({
        p_client:"c", p_session:"s", p_studio:"org", p_expected:edits,
        p_values:{ ...edits, preferred_name:"Lee Anne" },
      });
      return Response.json(typeof outcome === "string" ? outcome : outcome());
    }
    expect(String(url)).toContain("studio_id=eq.org");
    expect(String(url)).toContain("id=eq.c");
    expect(String(url)).toContain("archived_at=is.null");
    return Response.json([{ ...edits, name:"Alex Jones" }]);
  });
  vi.mocked(createAdminClient).mockReturnValue(createClient("https://unit.invalid", "example", { global:{ fetch } }));
  return fetch;
}

afterEach(() => { vi.clearAllMocks(); vi.unstubAllEnvs(); });
describe("portal profile", () => {
  it("normalises a preferred name, writes only editable fields and derives identity from the session", async () => {
    const fetch = active();
    const data = form();
    data.set("preferred_name", " Lee   Anne ");
    data.set("client_id", "another");
    data.set("email", "ignored@example.test");
    expect((await saveProfile(revision, data)).error).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("reports each database outcome as its own result instead of one conflict", async () => {
    const save = async (outcome: string) => {
      active(outcome);
      const data = form();
      data.set("preferred_name", "Lee Anne");
      return saveProfile(revision, data);
    };
    expect((await save("saved")).error).toBeNull();
    expect((await save("invalid")).error).toBe("Check the length and characters in each field.");
    expect((await save("stale")).error).toContain("Reload the page");
    expect((await save("refused")).error).toBe("Please sign in again.");
    expect((await save("unexpected")).error).toBe("Your profile could not be saved. Try again later.");
    expect((await save("true")).error).toBe("Your profile could not be saved. Try again later.");
  });
  it("rejects stale sessions, incomplete forms and unconfirmed preferred name deletion", async () => {
    const fetch = active();
    expect((await saveProfile("stale",form())).error).toBeTruthy();
    expect((await saveProfile(revision,new FormData())).error).toBeTruthy();
    const data = form();
    data.set("preferred_name", "");
    expect((await saveProfile(revision,data)).error).toContain("Confirm");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("blocks both mutations when the portal is disabled", async () => {
    vi.mocked(requirePortalSessionForAction).mockResolvedValue({ ok:false, code:"portal_disabled", error:"disabled" });
    expect((await saveProfile(revision, form())).error).toBe("disabled");
    expect((await changeProfilePhoto(form())).error).toBe("disabled");
    expect(createAdminClient).not.toHaveBeenCalled();
  });
  it("keeps photo reads and writes dormant and enforces path scope", async () => {
    vi.stubEnv("HONE_PORTAL_ID_PHOTO_ENABLED", "false");
    active();
    expect(await photoCommand(session,"read")).toBeNull();
    expect((await changeProfilePhoto(form())).error).toBeTruthy();
    expect(createAdminClient).not.toHaveBeenCalled();
    const studio = crypto.randomUUID(), client = crypto.randomUUID();
    const path = `${studio}/${client}/${crypto.randomUUID()}.webp`;
    expect(validPhotoPath(path, studio,client)).toBe(true);
    expect(validPhotoPath(path, client,studio)).toBe(false);
  });
  it("only emits a square, metadata-free derivative of a raster image", async () => {
    const png = await sharp({ create:{width:640,height:480,channels:3,background:"white"} }).png().withMetadata().toBuffer();
    const bytes = await encodeProfileImage(new File([new Uint8Array(png)], "sample.png"));
    expect(bytes).toBeTruthy();
    const meta = await sharp(bytes!).metadata();
    expect(meta).toMatchObject({ format:"webp",width:384,height:384 });
    expect(meta.exif).toBeUndefined();
    expect(await encodeProfileImage(new File(["<svg/>"],"image.png"))).toBeNull();
  });
});

it("seed 6405 converges on a withdrawn profile photo for the signed-in client", async () => {
  vi.stubEnv("HONE_PORTAL_ID_PHOTO_ENABLED", "true");
  active();
  const photos = new Set([session.clientId, "other"]);
  const fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (String(url).endsWith("pending_client_id_photo_object_deletions")) return Response.json([]);
    const command = JSON.parse(String(init?.body));
    expect(command).toMatchObject({ p_session: session.id, p_studio: session.studioId, p_operation: "withdraw" });
    photos.delete(command.p_client);
    return Response.json({ ok: true });
  });
  vi.mocked(createAdminClient).mockReturnValue(createClient("https://unit.invalid", "example", { global: { fetch } }));
  const pair = await replayPair(() => {
    const fd = new FormData();
    fd.set("scope", photoScope(session));
    fd.set("operation", "withdraw");
    return changeProfilePhoto(fd);
  });
  expect(pair).toEqual([{ error: null }, { error: null }]);
  expect([...photos]).toEqual(["other"]);
});

it("[seed 7030] two profile edits against one revision save once and surface the stale result", async () => {
  let commits = 0;
  const fetch = active(() => commits++ === 0 ? "saved" : "stale");
  const results = await replayPair(() => {
    const data = form();
    data.set("preferred_name", "Lee Anne");
    return saveProfile(revision, data);
  });
  expect(fetch).toHaveBeenCalledTimes(4);
  expect(results.filter(r => r.error === null)).toHaveLength(1);
  expect(results.find(r => r.error)?.error).toContain("Reload");
});
