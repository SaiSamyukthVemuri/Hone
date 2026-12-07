import { afterEach, describe, expect, it, vi } from "vitest";

// HON-43 upload retry, Codex P2 on #1951: a retry must be idempotent when the
// upload's RESPONSE is lost. The connection can drop after the server stored
// the photo; the screen then keeps the file and Retry sends it again. The
// browser gives each selected file ONE id at selection and resends it on every
// retry; the action uses it as the image id and storage path, so a repeat
// stores nothing new and reports success. One row, one object.
//
// In-memory storage and metadata planes stand in for Supabase.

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
// Interleaving hooks (Codex P2 round 2): run another attempt at a chosen point.
let beforeRemove: (() => Promise<void>) | null = null;
let beforeInsert: (() => Promise<void>) | null = null;
let insertFailsOnce = false;
let labelFails = false;
// Codex P2 on #1951: storage refuses the RESTORING upload (a transient 503).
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
        if (row) row.capture_stage = String(p.p_stage); // the command overwrites the current label
        return { data: true, error: null };
      }
      if (name !== "create_treatment_image_metadata") return { data: true, error: null };
      const id = String(p.p_id);
      if (beforeInsert) {
        const hook = beforeInsert;
        beforeInsert = null;
        await hook();
      }
      if (insertFailsOnce) {
        // A transient metadata failure (not a duplicate key).
        insertFailsOnce = false;
        return { data: null, error: { code: "08006", message: "connection failure" } };
      }
      if (insertRaceOnce) {
        // A concurrent request with the same id recorded the row first.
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
        // An empty id is treated as absent: the server mints one (older pages).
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

// Codex P2 round 2 on #1951 (actions.ts:320): a disconnected attempt A is still
// running when its retry B starts. A's metadata insert fails and its cleanup
// removes the shared object. The photo B recorded must still have its object.
describe("same-id attempts never leave a recorded photo without its object", () => {
  it("B records the photo while A is about to remove the object: the object survives", async () => {
    insertFailsOnce = true; // A's insert fails transiently
    let b: Awaited<ReturnType<typeof uploadTreatmentImageAction>> | null = null;
    beforeRemove = async () => {
      // B runs to completion between A's failed insert and A's removal.
      b = await uploadTreatmentImageAction(formData());
    };
    await uploadTreatmentImageAction(formData());
    expect(b).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect(objects.has(EXPECTED_PATH)).toBe(true);
  });

  it("A removes the object just before B records the photo: B puts the object back", async () => {
    objects.set(EXPECTED_PATH, Buffer.from("sanitized-bytes")); // A's stored, unrecorded object
    beforeInsert = async () => {
      // A's cleanup lands after B's upload, right before B's insert.
      objects.delete(EXPECTED_PATH);
    };
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    expect(rows.size).toBe(1);
    expect(objects.has(EXPECTED_PATH)).toBe(true);
  });
});

// Codex P2 on #1951 (actions.ts:284): the restoring upload's result was ignored,
// so a storage refusal still reported success, the browser dropped its retained
// file, and the gallery row pointed at a missing photo. A failed restore is a
// retryable failure, and it never touches the recorded row.
describe("a restore that storage refuses is a retryable failure", () => {
  it("retry of a recorded photo whose object is missing: the 503 is reported, the row stays", async () => {
    expect(await uploadTreatmentImageAction(formData())).toEqual({ ok: true });
    objects.delete(EXPECTED_PATH);
    restoreFails = true;
    const r = await uploadTreatmentImageAction(formData());
    expect(r).toEqual({ ok: false, error: "Could not store the image. Please retry." });
    expect(rows.size).toBe(1);
    expect(objects.has(EXPECTED_PATH)).toBe(false);
    // The next retry, with storage back, restores it and reports success.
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

// Codex P2 round 2 on #1951 (actions.ts:255): the first attempt recorded the
// photo but its label failed (labelNotSaved), and that response was lost. The
// retry must not hide the warning.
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

  // Codex P2 on #1951 (actions.ts:269): the already-recorded retry replayed the original label unconditionally, so a Before saved,
  // response lost, then corrected to After by a practitioner, flipped back to Before on retry. The replay is only for a photo whose
  // original label operation is still unapplied (still unlabelled).
  it("keeps a later correction: Before saved, response lost, corrected to After, retry leaves After", async () => {
    expect(await uploadTreatmentImageAction(formData(UPLOAD_ID, CLIENT, "before"))).toEqual({ ok: true });
    expect(rows.get(UPLOAD_ID)?.capture_stage).toBe("before");
    rows.get(UPLOAD_ID)!.capture_stage = "after"; // CaptureStageControl, by this or another practitioner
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

