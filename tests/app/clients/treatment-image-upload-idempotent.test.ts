import { commandRace, replayPair } from "../../helpers/replay";
import { afterEach, describe, expect, it, vi } from "vitest";
const STUDIO = "11111111-1111-1111-1111-111111111111";
const CLIENT = "22222222-2222-2222-2222-222222222222";
const OTHER_CLIENT = "33333333-3333-3333-3333-333333333333";
const PRACT = "44444444-4444-4444-4444-444444444444";
const UPLOAD_ID = "5b0e8d1c-7f3a-4c2e-9a6b-1d2e3f405162";
const SESSION = "66666666-6666-4666-8666-666666666666";
type Row = { uploaded_by: string; id: string; studio_id: string; client_id: string; session_id: string | null; session_block_id: string | null; deleted_at: string | null; storage_path: string; capture_stage?: string | null };
const rows = new Map<string, Row>();
const objects = new Map<string, Buffer>();
const removed: string[] = [];
let uploadRace: ReturnType<typeof commandRace> | undefined;
const bindings = new Map<string, string>();
let imageBytes = "sanitized-bytes";
let insertRaceOnce = false;
let beforeRemove: (() => Promise<void>) | null = null;
let beforeInsert: (() => Promise<void>) | null = null;
let insertFailsOnce = false;
let labelFails = false;
let restoreFails = false;
let detailsError: { code: string; message: string } | null = null;
const labelCalls: Array<{ id: string; stage: string }> = [];
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: vi.fn(async () => ({
    practitioner: { id: PRACT, active: true },
    studio: { id: STUDIO },
  })),
}));
function chainFor(table: string) {
  const filters: Record<string, unknown> = {};
  const chain: Record<string, unknown> = {};
  chain.select = vi.fn(() => chain);
  chain.eq = vi.fn((col: string, val: unknown) => {
    filters[col] = val;
    return chain;
  });
  chain.is = vi.fn(() => chain);
  chain.maybeSingle = vi.fn(async () => {
    if (table === "clients") {
      return { data: filters.id === CLIENT || filters.id === OTHER_CLIENT ? { id: filters.id } : null, error: null };
    }
    if (table === "sessions") {
      return { data: filters.id === SESSION ? { id: SESSION } : null, error: null };
    }
    if (table === "treatment_images") {
      const row = rows.get(String(filters.id));
      const match = row && Object.entries(filters).every(([k, v]) => (row as Record<string, unknown>)[k] === v);
      return { data: match ? { ...row } : null, error: null };
    }
    return { data: null, error: null };
  });
  return chain;
}
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: vi.fn((table: string) => chainFor(table)),
    rpc: vi.fn(async (name: string, p: Record<string, unknown>) => {
      if (name === "set_treatment_image_capture_stage") {
        labelCalls.push({ id: String(p.p_image_id), stage: String(p.p_stage) });
        if (labelFails) return { data: null, error: { code: "XX000", message: "label failed" } };
        const row = rows.get(String(p.p_image_id));
        if (row) row.capture_stage = String(p.p_stage);
        return { data: true, error: null };
      }
      if (name === "set_treatment_image_details" && detailsError) return { data: null, error: detailsError };
      if (name !== "create_treatment_image_metadata") return { data: true, error: null };
      const id = String(p.p_id);
      if (beforeInsert) {
        const hook = beforeInsert;
        beforeInsert = null;
        await hook();
      }
      if (insertFailsOnce) {
        insertFailsOnce = false;
        return { data: null, error: { code: "08006", message: "connection failure" } };
      }
      if (insertRaceOnce) {
        insertRaceOnce = false;
        rows.set(id, { uploaded_by: PRACT, id, studio_id: STUDIO, client_id: String(p.p_client_id), session_id: null, session_block_id: null, deleted_at: null, storage_path: String(p.p_storage_path) });
        return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      }
      if (rows.has(id)) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      rows.set(id, {
        uploaded_by: PRACT, id,
        studio_id: STUDIO,
        client_id: String(p.p_client_id),
        session_id: (p.p_session_id as string | null) ?? null,
        session_block_id: (p.p_session_block_id as string | null) ?? null,
        deleted_at: null,
        storage_path: String(p.p_storage_path),
      });
      return { data: id, error: null };
    }),
  })),
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn((table: string) => chainFor(table)),
    rpc: async (name: string, args: { p_image: string; p_digest: string }) => {
      expect(name).toBe("reserve_treatment_image_upload");
      expect(args.p_digest).toMatch(/^[a-f0-9]{64}$/);
      const id = args.p_image;
      const previous = bindings.get(id);
      const existing = rows.get(id) ?? null;
      const binding = JSON.stringify(args);
      if (previous && previous !== binding) return { error: { code: "HN409" }, data: null };
      if (!existing) bindings.set(id, binding);
      return { data: { existing, bound: bindings.has(id) }, error: null };
    },
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn(async (path: string, bytes: Buffer, opts: { upsert?: boolean }) => {
          await uploadRace?.arrive();
          if (objects.has(path) && !opts?.upsert) {
            return { error: { statusCode: "409", error: "Duplicate", message: "The resource already exists" } };
          }
          if (restoreFails && rows.size > 0) {
            return { error: { statusCode: "503", error: "Unavailable", message: "Service unavailable" } };
          }
          objects.set(path, bytes);
          return { error: null };
        }),
        download: vi.fn(async (path: string) => ({
          data: objects.has(path) ? new Blob([new Uint8Array(objects.get(path)!)]) : null, error: null,
        })),
        exists: vi.fn(async (path: string) => ({ data: objects.has(path), error: null })),
        remove: vi.fn(async (paths: string[]) => {
          if (beforeRemove) {
            const hook = beforeRemove;
            beforeRemove = null;
            await hook();
          }
          for (const p of paths) {
            objects.delete(p);
            removed.push(p);
          }
          return { error: null };
        }),
      })),
    },
  })),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn(async () => {}) }));
vi.mock("@/lib/images/treatment-image-sanitize", () => ({
  sanitizeTreatmentImage: vi.fn(async () => ({
    ok: true,
    bytes: Buffer.from(imageBytes),
    contentType: "image/jpeg",
  })),
}));
import { uploadTreatmentImageAction } from "@/app/(app)/clients/[id]/images/actions";
function formData(uploadId: string | null = UPLOAD_ID, clientId = CLIENT, stage?: "before" | "after"): FormData {
  const fd = new FormData();
  fd.set("clientId", clientId);
  if (stage) {
    fd.set("sessionId", SESSION);
    fd.set("captureStage", stage);
  }
  if (uploadId !== null) fd.set("uploadId", uploadId);
  fd.set("file", new File([Buffer.from("original-bytes")], "photo.jpg", { type: "image/jpeg" }));
  return fd;
}
const EXPECTED_PATH = `${STUDIO}/${CLIENT}/${UPLOAD_ID}.jpg`;
afterEach(() => {
  imageBytes = "sanitized-bytes";
  uploadRace = undefined;
  bindings.clear();
  rows.clear();
  objects.clear();
  removed.length = 0;
  insertRaceOnce = false;
  beforeRemove = null;
  beforeInsert = null;
  insertFailsOnce = false;
  labelFails = false;
  restoreFails = false;
  detailsError = null;
  labelCalls.length = 0;
  vi.clearAllMocks();
});
describe("upload retry with the same upload id", () => {
  it("uses the browser's upload id as the image id and storage path", async () => {
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect([...rows.keys()]).toEqual([UPLOAD_ID]);
    expect([...objects.keys()]).toEqual([EXPECTED_PATH]);
  });
  it("the same id sent twice (response lost, then Retry) leaves one row and one object, and both succeed", async () => {
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect(objects.size).toBe(1);
    expect(removed).toEqual([]);
  });
  it("a retry after the object was stored but the row was not (request died in between) records it once", async () => {
    objects.set(EXPECTED_PATH, Buffer.from("sanitized-bytes"));
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect(objects.size).toBe(1);
  });
  it("a concurrent duplicate that records the row first does not remove the stored photo", async () => {
    insertRaceOnce = true;
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect(objects.has(EXPECTED_PATH)).toBe(true);
    expect(removed).toEqual([]);
  });
  it("refuses an id already used for another client, storing and removing nothing", async () => {
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, OTHER_CLIENT))).toEqual({ ok: true });
    const before = new Map(objects);
    const res = await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT));
    expect(res.ok).toBe(false);
    expect(rows.size).toBe(1);
    expect(rows.get(UPLOAD_ID)!.client_id).toBe(OTHER_CLIENT);
    expect(objects).toEqual(before);
    expect(removed).toEqual([]);
  });
  it("refuses an id whose photo was archived, and leaves the archived photo's object alone", async () => {
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    rows.get(UPLOAD_ID)!.deleted_at = "2026-12-05T00:00:00Z";
    const res = await uploadTreatmentImageAction(formData());
    expect(res.ok).toBe(false);
    expect(objects.has(EXPECTED_PATH)).toBe(true);
    expect(removed).toEqual([]);
  });
  it("refuses an upload id that is not a UUID, before any storage write", async () => {
    for (const bad of ["../../etc", "not-a-uuid", `${UPLOAD_ID}/x`, ""]) {
      const res = await uploadTreatmentImageAction(formData(bad));
      expect(res.ok).toBe(false);
      expect(objects.size).toBe(0);
    }
    expect([...objects.keys()].every((p) => !p.includes("..") && !p.includes("not-a-uuid"))).toBe(true);
  });
  it("without an upload id the legacy page must refresh before storing anything", async () => {
    expect(await uploadTreatmentImageAction(formData(null))).toMatchObject({ ok: false, error: expect.stringContaining("refresh") });
    expect(rows.size).toBe(0);
    expect(objects.size).toBe(0);
  });
});
describe("same-id attempts never leave a recorded photo without its object", () => {
  it("B records the photo while A is about to remove the object: the object survives", async () => {
    insertFailsOnce = true;
    let b: Awaited<ReturnType<typeof uploadTreatmentImageAction>> | null = null;
    beforeRemove = async () => {
      b = await uploadTreatmentImageAction(formData());
    };
    await uploadTreatmentImageAction(formData());
    expect(b).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect(objects.has(EXPECTED_PATH)).toBe(true);
  });
  it("A removes the object just before B records the photo: B puts the object back", async () => {
    objects.set(EXPECTED_PATH, Buffer.from("sanitized-bytes"));
    beforeInsert = async () => {
      objects.delete(EXPECTED_PATH);
    };
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect(objects.has(EXPECTED_PATH)).toBe(true);
  });
});
describe("a restore that storage refuses is a retryable failure", () => {
  it("retry of a recorded photo whose object is missing: the 503 is reported, the row stays", async () => {
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    objects.delete(EXPECTED_PATH);
    restoreFails = true;
    const r = await uploadTreatmentImageAction(formData());
    expect(r).toEqual({ ok: false, error: "Could not store the image. Please retry." });
    expect(rows.size).toBe(1);
    expect(objects.has(EXPECTED_PATH)).toBe(false);
    restoreFails = false;
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect(objects.has(EXPECTED_PATH)).toBe(true);
  });
  it("cleanup removed the object after the row was recorded, and the put-back is refused: not a success", async () => {
    objects.set(EXPECTED_PATH, Buffer.from("sanitized-bytes"));
    beforeInsert = async () => {
      objects.delete(EXPECTED_PATH);
      restoreFails = true;
    };
    const r = await uploadTreatmentImageAction(formData());
    expect(r).toEqual({ ok: false, error: "Could not store the image. Please retry." });
    expect(rows.size).toBe(1);
  });
});
describe("a same-id retry keeps the capture-stage outcome", () => {
  it("re-attempts the label on retry and reports success when it now saves", async () => {
    labelFails = true;
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"))).toEqual({ ok: true, labelNotSaved: true });
    labelFails = false;
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"))).toEqual({ ok: true });
    expect(labelCalls).toEqual([
      { id: UPLOAD_ID, stage: "before" },
      { id: UPLOAD_ID, stage: "before" },
    ]);
    expect(rows.size).toBe(1);
  });
  it("keeps a later correction: Before saved, response lost, corrected to After, retry leaves After", async () => {
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"))).toEqual({ ok: true });
    expect(rows.get(UPLOAD_ID)?.capture_stage).toBe("before");
    rows.get(UPLOAD_ID)!.capture_stage = "after";
    labelCalls.length = 0;
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"))).toEqual({ ok: true });
    expect(rows.get(UPLOAD_ID)?.capture_stage).toBe("after");
    expect(labelCalls).toEqual([]);
  });
  it("keeps the same label without writing it again when the retry finds it already saved", async () => {
    await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "after"));
    labelCalls.length = 0;
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "after"))).toEqual({ ok: true });
    expect(rows.get(UPLOAD_ID)?.capture_stage).toBe("after");
    expect(labelCalls).toEqual([]);
  });
  it.each([
    ["the save fails", { code: "08006", message: "connection failure" }],
    ["someone else changed them first", { code: "HN409", message: "changed_elsewhere" }],
  ])("reports detailsNotSaved on retry when %s", async (_why, error) => {
    await uploadTreatmentImageAction(formData());
    detailsError = error;
    const retry = formData();
    retry.set("photoTitle", "Left cheek");
    expect(await uploadTreatmentImageAction(retry)).toEqual({ ok: true, detailsNotSaved: true });
    detailsError = null;
    expect(await uploadTreatmentImageAction(retry)).toEqual({ ok: true });
    expect(rows.size).toBe(1);
  });
  it("still reports labelNotSaved on retry when the label cannot be saved", async () => {
    labelFails = true;
    await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"));
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"))).toEqual({ ok: true, labelNotSaved: true });
    expect(rows.size).toBe(1);
  });
});

it("[seed 7010] one upload id from two tabs leaves one stored object and one photo", async () => {
  const race = uploadRace = commandRace();
  expect(await replayPair(() => race.invoke(() => uploadTreatmentImageAction(formData())))).toEqual([{ ok: true }, { ok: true }]);
  expect(rows.size).toBe(1);
  expect(objects.size).toBe(1);
  expect(removed).toEqual([]);
});

it("[seed 7110] keyless photo submissions cannot create duplicates", async () => {
  const results = await replayPair(() => uploadTreatmentImageAction(formData(null)));
  expect(rows.size).toBe(0);
  expect(objects.size).toBe(0);
  expect(results.every(r => !r.ok)).toBe(true);
});

it("[seed 7210] an in-flight or recorded photo is never replaced with other bytes or rebound to another actor", async () => {
  const prior = Buffer.from("another photo");
  objects.set(EXPECTED_PATH, prior);
  expect((await uploadTreatmentImageAction(formData())).ok).toBe(false);
  expect(objects.get(EXPECTED_PATH)).toEqual(prior);
  expect(rows.size).toBe(0);
  objects.clear();
  expect((await uploadTreatmentImageAction(formData())).ok).toBe(true);
  objects.set(EXPECTED_PATH, prior);
  expect((await uploadTreatmentImageAction(formData())).ok).toBe(false);
  expect(objects.get(EXPECTED_PATH)).toEqual(prior);
  objects.set(EXPECTED_PATH, Buffer.from("sanitized-bytes"));
  rows.get(UPLOAD_ID)!.uploaded_by = "another";
  expect((await uploadTreatmentImageAction(formData())).ok).toBe(false);
  expect(removed).toEqual([]);
  expect(rows.size).toBe(1);
});

it("[seed 7310] storage loss cannot turn an old upload ID into permission to replace a photo", async () => {
  expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
  objects.delete(EXPECTED_PATH);
  imageBytes = "different-bytes";
  expect((await uploadTreatmentImageAction(formData())).ok).toBe(false);
  expect(objects.size).toBe(0);
  expect(rows.size).toBe(1);
  imageBytes = "sanitized-bytes";
  expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
  expect(objects.get(EXPECTED_PATH)).toEqual(Buffer.from("sanitized-bytes"));
  expect(rows.size).toBe(1);
});

it("[seed 7410] missing legacy bytes have to be verified before an operator restores them", async () => {
  expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
  bindings.clear();
  expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
  objects.clear();
  expect(await uploadTreatmentImageAction(formData())).toMatchObject({ ok: false, error: expect.stringContaining("support") });
  expect(objects.size).toBe(0);
  expect(rows.size).toBe(1);
  expect(bindings.size).toBe(0);
});
