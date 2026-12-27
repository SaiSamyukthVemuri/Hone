import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { changeClientIdPhoto } from "@/app/(app)/clients/id-photo-actions";
import { GET } from "@/app/api/clients/[clientId]/identification-photo/route";
import { POST } from "@/app/api/clients/identification-photos/route";

const db = vi.hoisted(() => ({
  role: "practitioner",
  from: vi.fn(), select: vi.fn(), eq: vi.fn(), is: vi.fn(), in: vi.fn(),
  maybeSingle: vi.fn(), rpc: vi.fn(), bucket: vi.fn(), upload: vi.fn(), download: vi.fn(),
}));
const studio = "11111111-1111-4111-8111-111111111111";
const client = "22222222-2222-4222-8222-222222222222";
const path = `${studio}/${client}/33333333-3333-4333-8333-333333333333.webp`;
const bucket = "client-identification-photos";
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { role: db.role }, studio: { id: studio } }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({ rpc: db.rpc, storage: { from: db.bucket } }),
}));

const read = () => GET(new Request("https://example.org"), { params: Promise.resolve({ clientId: client }) });
const batch = (ids: string[]) => POST(new Request("https://example.org", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids),
}));

function form(operation: string) {
  const data = new FormData();
  data.set("client", client);
  data.set("operation", operation);
  return data;
}

async function photo() {
  const data = form("save");
  const png = await sharp({ create: { width: 20, height: 10, channels: 3, background: "#abbccd" } })
    .withMetadata().png().toBuffer();
  data.set("image", new File([new Uint8Array(png)], "synthetic.png", { type: "image/png" }));
  data.set("permission", "yes");
  data.set("version", "v1");
  data.set("hash", "current");
  return data;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("HONE_STAFF_ID_PHOTOS_ENABLED", "true");
  db.role = "practitioner";
  for (const call of [db.from, db.select, db.eq, db.is, db.bucket]) call.mockReturnValue(db);
  db.maybeSingle.mockResolvedValue({ data: { id: client, storage_path: path } });
  db.in.mockResolvedValue({ data: [{ client_id: client, updated_at: "v2" }] });
  db.download.mockResolvedValue({ data: new Blob(["image"]) });
  db.upload.mockResolvedValue({ error: null });
  db.rpc.mockImplementation(async (name: string) => {
    switch (name) {
      case "client_id_photo_enabled":
      case "withdraw_client_id_photo_consent":
      case "remove_client_id_photo": return { data: true };
      case "client_id_photo_wording_current": return { data: [{ version: "v1" }] };
      case "record_client_id_photo_consent": return { data: "grant" };
      case "reserve_client_id_photo_path": return { data: path };
      case "set_client_id_photo": return { data: client };
      case "pending_client_id_photo_object_deletions": return { data: [] };
      default: throw new Error("Unexpected database command");
    }
  });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe("staff identification photos", () => {
  it.each(["receptionist", "disabled"])("denies %s before querying or reading bytes", async mode => {
    if (mode === "disabled") vi.stubEnv("HONE_STAFF_ID_PHOTOS_ENABLED", "false");
    else db.role = mode;
    expect((await read()).status).toBe(404);
    expect(await (await batch([client])).json()).toBeNull();
    expect((await changeClientIdPhoto(form("remove"))).error).toBeTruthy();
    expect(db.from).not.toHaveBeenCalled();
    expect(db.bucket).not.toHaveBeenCalled();
  });

  it("returns only the visible page's versions and wording, never object paths", async () => {
    expect(await (await batch(Array(101).fill(client))).json()).toBeNull();
    expect(db.from).not.toHaveBeenCalled();
    const response = await batch([client]);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ versions: { [client]: "v2" }, wording: { version: "v1" } });
    expect(db.eq).toHaveBeenCalledWith("studio_id", studio);
    expect(db.in).toHaveBeenCalledWith("client_id", [client]);
  });

  it("serves only the authorized private object without caching", async () => {
    db.role = "owner";
    const response = await read();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(await response.text()).toBe("image");
    expect(db.eq).toHaveBeenCalledWith("studio_id", studio);
    expect(db.eq).toHaveBeenCalledWith("client_id", client);
    expect(db.bucket).toHaveBeenCalledWith(bucket);
    expect(db.download).toHaveBeenCalledWith(path);
  });

  it("rejects a mismatched path and rechecks consent after a download", async () => {
    db.maybeSingle.mockResolvedValueOnce({ data: { storage_path: path.replace(studio, client) } });
    expect((await read()).status).toBe(404);
    expect(db.download).not.toHaveBeenCalled();
    db.maybeSingle.mockResolvedValueOnce({ data: { storage_path: path } }).mockResolvedValueOnce({ data: null });
    expect((await read()).status).toBe(404);
    expect(db.download).toHaveBeenCalledTimes(1);
  });

  it("refuses a missing client, absent permission or invalid bytes before recording consent", async () => {
    db.maybeSingle.mockResolvedValueOnce({ data: null });
    expect((await changeClientIdPhoto(form("remove"))).error).toBeTruthy();
    const data = await photo();
    data.delete("permission");
    expect((await changeClientIdPhoto(data)).error).toBeTruthy();
    data.set("permission", "yes");
    data.set("image", new File(["bad"], "fake.png", { type: "image/png" }));
    expect((await changeClientIdPhoto(data)).error).toBeTruthy();
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.is).toHaveBeenCalledWith("archived_at", null);
  });

  it("does not upload if consent is stale or the reservation belongs to another client", async () => {
    db.rpc.mockResolvedValueOnce({ error: { message: "stale" } });
    expect((await changeClientIdPhoto(await photo())).error).toBeTruthy();
    db.rpc.mockResolvedValueOnce({ data: "grant" }).mockResolvedValueOnce({ data: path.replace(client, studio) });
    expect((await changeClientIdPhoto(await photo())).error).toBeTruthy();
    expect(db.upload).not.toHaveBeenCalled();
  });

  it("replaces via a fresh reservation and commits only the re-encoded square WebP", async () => {
    expect(await changeClientIdPhoto(await photo())).toEqual({ error: null });
    expect(db.rpc.mock.calls.map(([key]) => key).slice(0, 3)).toEqual([
      "record_client_id_photo_consent", "reserve_client_id_photo_path", "set_client_id_photo",
    ]);
    expect(db.rpc).toHaveBeenCalledWith("record_client_id_photo_consent", {
      p_client_id: client, p_wording_version: "v1", p_wording_sha256: "current",
      p_channel: "in_person", p_provided_by: "client",
    });
    const bytes = db.upload.mock.calls[0][1] as Buffer;
    expect(db.upload).toHaveBeenCalledWith(path, bytes, { upsert: false, contentType: "image/webp", cacheControl: "0" });
    const meta = await sharp(bytes).metadata();
    expect(meta).toMatchObject({ width: 384, height: 384, format: "webp" });
    expect(meta.exif).toBeUndefined();
    expect(db.rpc).toHaveBeenCalledWith("set_client_id_photo", {
      p_client_id: client, p_storage_path: path, p_byte_size: bytes.length, p_width: 384, p_height: 384,
    });
  });

  it("does not commit a failed upload or claim success after a rejected commit", async () => {
    db.upload.mockResolvedValueOnce({ error: true });
    expect((await changeClientIdPhoto(await photo())).error).toBeTruthy();
    expect(db.rpc.mock.calls.some(([name]) => name === "set_client_id_photo")).toBe(false);
    db.rpc.mockResolvedValueOnce({ data: "grant" }).mockResolvedValueOnce({ data: path })
      .mockResolvedValueOnce({ error: true });
    expect((await changeClientIdPhoto(await photo())).error).toBeTruthy();
  });

  it.each([["remove", "remove_client_id_photo"], ["withdraw", "withdraw_client_id_photo_consent"]])(
    "uses the scoped %s command before draining queued deletions", async (operation, command) => {
      expect(await changeClientIdPhoto(form(operation))).toEqual({ error: null });
      expect(db.rpc).toHaveBeenNthCalledWith(1, command, { p_client_id: client });
      expect(db.rpc.mock.calls[1][0]).toBe("pending_client_id_photo_object_deletions");
      expect(db.upload).not.toHaveBeenCalled();
    },
  );
});
