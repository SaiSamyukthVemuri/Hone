import { afterEach, describe, expect, it, vi } from "vitest";
const STUDIO = "11111111-1111-1111-1111-111111111111";
const CLIENT = "22222222-2222-2222-2222-222222222222";
const OTHER_CLIENT = "33333333-3333-3333-3333-333333333333";
const PRACT = "44444444-4444-4444-4444-444444444444";
const UPLOAD_ID = "5b0e8d1c-7f3a-4c2e-9a6b-1d2e3f405162";
const SESSION = "66666666-6666-4666-8666-666666666666";
type Row = { id: string; studio_id: string; client_id: string; session_id: string | null; session_block_id: string | null; deleted_at: string | null; storage_path: string; capture_stage?: string | null };
const rows = new Map<string, Row>();
const objects = new Map<string, Buffer>();
const removed: string[] = [];
let insertRaceOnce = false;
let beforeRemove: (() => Promise<void>) | null = null;
let beforeInsert: (() => Promise<void>) | null = null;
let insertFailsOnce = false;
let labelFails = false;
let detailsFail = false;
const NO_DETAILS = { title: null, note: null, area: null, side: null, taken_on: null, kind: null };
const storedDetails = new Map<string, Record<string, unknown>>();
let restoreFails = false;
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
      const details = { title: p.p_title, note: p.p_note, area: p.p_area, side: p.p_side, taken_on: p.p_taken_on, kind: p.p_kind };
      if (name === "set_treatment_image_details") {
        if (detailsFail) return { data: null, error: { code: "XX000", message: "details failed" } };
        const id = String(p.p_image_id);
        if (p.p_expected !== null && JSON.stringify(p.p_expected) !== JSON.stringify(storedDetails.get(id) ?? NO_DETAILS)) {
          return { data: null, error: { code: "HN409", message: "changed_elsewhere" } };
        }
        storedDetails.set(id, details);
        return { data: id, error: null };
      }
      if (name === "create_treatment_image_with_details" && !rows.has(String(p.p_id))) storedDetails.set(String(p.p_id), details);
      if (name !== "create_treatment_image_metadata" && name !== "create_treatment_image_with_details") return { data: true, error: null };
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
        rows.set(id, { id, studio_id: STUDIO, client_id: String(p.p_client_id), session_id: null, session_block_id: null, deleted_at: null, storage_path: String(p.p_storage_path) });
        return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      }
      if (rows.has(id)) return { data: null, error: { code: "23505", message: "duplicate key value violates unique constraint" } };
      rows.set(id, {
        id,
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
    storage: {
      from: vi.fn(() => ({
        upload: vi.fn(async (path: string, bytes: Buffer, opts: { upsert?: boolean }) => {
          if (objects.has(path) && !opts?.upsert) {
            return { error: { statusCode: "409", error: "Duplicate", message: "The resource already exists" } };
          }
          if (restoreFails && opts?.upsert) {
            return { error: { statusCode: "503", error: "Unavailable", message: "Service unavailable" } };
          }
          objects.set(path, bytes);
          return { error: null };
        }),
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
    bytes: Buffer.from("sanitized-bytes"),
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
  rows.clear();
  objects.clear();
  removed.length = 0;
  insertRaceOnce = false;
  beforeRemove = null;
  beforeInsert = null;
  insertFailsOnce = false;
  labelFails = false;
  detailsFail = false;
  storedDetails.clear();
  restoreFails = false;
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
      if (bad === "") {
        expect(res).toEqual({ ok: true });
      } else {
        expect(res.ok).toBe(false);
      }
    }
    expect([...objects.keys()].every((p) => !p.includes("..") && !p.includes("not-a-uuid"))).toBe(true);
  });
  it("without an upload id (a page from before this change) the server still mints one", async () => {
    expect(await uploadTreatmentImageAction(formData(null))).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect([...rows.keys()][0]).not.toBe(UPLOAD_ID);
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
  it("still reports labelNotSaved on retry when the label cannot be saved", async () => {
    labelFails = true;
    await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"));
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"))).toEqual({ ok: true, labelNotSaved: true });
    expect(rows.size).toBe(1);
  });
});
describe("a retry whose first answer was lost keeps the details corrected in between", () => {
  const sent = { title: "", note: "", area: "", side: "", takenOn: "", kind: "" };
  function attempt(details: Partial<typeof sent>, before?: Partial<typeof sent>): FormData {
    const all = { ...sent, ...details };
    const fd = formData();
    fd.set("photoTitle", all.title);
    fd.set("photoNote", all.note);
    fd.set("photoArea", all.area);
    fd.set("photoSide", all.side);
    fd.set("photoTakenOn", all.takenOn);
    fd.set("photoKind", all.kind);
    if (before) fd.set("photoSentBefore", JSON.stringify({ ...sent, ...before }));
    return fd;
  }
  const stored = () => storedDetails.get(UPLOAD_ID);

  it("stores the corrected details on the one photo", async () => {
    await uploadTreatmentImageAction(attempt({ note: "Left chin", side: "left" }));
    expect(await uploadTreatmentImageAction(attempt({ note: "Right chin", side: "right" }, { note: " Left chin ", side: "left" }))).toEqual({ ok: true });
    expect(stored()).toEqual({ ...NO_DETAILS, note: "Right chin", side: "right" });
    expect(rows.size).toBe(1);
    expect(objects.size).toBe(1);
  });

  it("clears details that were removed before the retry", async () => {
    await uploadTreatmentImageAction(attempt({ note: "Wrong client" }));
    expect(await uploadTreatmentImageAction(attempt({}, { note: "Wrong client" }))).toEqual({ ok: true });
    expect(stored()).toEqual(NO_DETAILS);
  });

  it("the same details again change nothing", async () => {
    await uploadTreatmentImageAction(attempt({ title: "Chin" }));
    expect(await uploadTreatmentImageAction(attempt({ title: "Chin" }, { title: "Chin" }))).toEqual({ ok: true });
    expect(stored()).toEqual({ ...NO_DETAILS, title: "Chin" });
  });

  it("does not replace an edit someone made on the photo meanwhile, and says the details were not saved", async () => {
    await uploadTreatmentImageAction(attempt({ title: "Chin" }));
    storedDetails.set(UPLOAD_ID, { ...NO_DETAILS, title: "Edited in the gallery" });
    expect(await uploadTreatmentImageAction(attempt({ title: "Jaw" }, { title: "Chin" }))).toEqual({ ok: true, detailsNotSaved: true });
    expect(stored()).toEqual({ ...NO_DETAILS, title: "Edited in the gallery" });
  });

  it("says so when the corrected details cannot be stored", async () => {
    await uploadTreatmentImageAction(attempt({ title: "Chin" }));
    detailsFail = true;
    expect(await uploadTreatmentImageAction(attempt({ title: "Jaw" }, { title: "Chin" }))).toEqual({ ok: true, detailsNotSaved: true });
  });
});
