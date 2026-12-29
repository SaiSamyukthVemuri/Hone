import { canLabelPhotoAttachment } from "@/app/(app)/clients/[id]/images/photo-context";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { revalidatePath } from "next/cache";
const ROOT = process.cwd();
const DIR = "app/(app)/clients/[id]/images";
const read = (f: string) => readFileSync(join(ROOT, DIR, f), "utf8");
let rpcResult: { data: unknown; error: unknown } = { data: "img-1", error: null };
const rpcCalls: Array<{ name: string; params: Record<string, unknown> }> = [];
let photoRow: Record<string, unknown> | null = null;
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: vi.fn(() => ({
    rpc: async () => ({ data: { existing: null, bound: true }, error: null }),
    from: () => {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error: null }) };
      return query;
    },
    storage: {
      from: vi.fn(() => ({
        exists: async () => ({ data: true, error: null }),
        upload: vi.fn(async () => ({ error: null })),
        remove: vi.fn(async () => ({ error: null })),
      })),
    },
  })),
}));
vi.mock("@/lib/images/treatment-image-sanitize", () => ({
  sanitizeTreatmentImage: vi.fn(async () => ({
    ok: true,
    bytes: Buffer.from("sanitized"),
    contentType: "image/jpeg",
    thumbBytes: null,
  })),
}));
const STUDIO = "11111111-1111-1111-1111-111111111111";
const CLIENT = "22222222-2222-2222-2222-222222222222";
const SESSION = "33333333-3333-3333-3333-333333333333";
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: vi.fn(async () => ({
    practitioner: { id: "p", active: true },
    studio: { id: STUDIO },
  })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    from: vi.fn((table: string) => {
      const row = table === "clients" ? { id: CLIENT } : table === "sessions" ? { id: SESSION } : table === "treatment_images" ? photoRow : null;
      const chain: Record<string, unknown> = {};
      chain.select = vi.fn(() => chain);
      chain.eq = vi.fn(() => chain);
      chain.is = vi.fn(() => chain);
      chain.maybeSingle = vi.fn(async () => ({ data: row, error: null }));
      return chain;
    }),
    rpc: vi.fn(async (name: string, params: Record<string, unknown>) => {
      rpcCalls.push({ name, params });
      if (name === "create_treatment_image_metadata") return { data: params.p_id, error: null };
      return rpcResult;
    }),
  })),
}));
import {
  setTreatmentImageCaptureStageAction,
  updateTreatmentImageDetailsAction,
  uploadTreatmentImageAction,
} from "@/app/(app)/clients/[id]/images/actions";
import { captureStageRefocusTarget } from "@/app/(app)/clients/[id]/images/CaptureStageControl";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { CHANGED_ELSEWHERE_MESSAGE } from "@/lib/sessions/changed-elsewhere";
function uploadForm(extra: Record<string, string>): FormData {
  const fd = new FormData();
  fd.set("uploadId", "a6e2dde4-1903-43ae-8ada-5c53eb2c1029");
  fd.set("clientId", CLIENT);
  for (const [k, v] of Object.entries(extra)) fd.set(k, v);
  fd.set("file", new File([Buffer.from("jpeg-bytes")], "synthetic.jpg", { type: "image/jpeg" }));
  return fd;
}
beforeEach(() => {
  rpcResult = { data: "img-1", error: null };
  rpcCalls.length = 0;
  photoRow = null;
  vi.mocked(revalidatePath).mockClear();
});
describe("0232 action: setTreatmentImageCaptureStageAction", () => {
  it("sets, changes and clears through the 0232 command", async () => {
    for (const stage of ["before", "after", null] as const) {
      expect(await setTreatmentImageCaptureStageAction({ imageId: "img-1", clientId: "c-1", stage })).toEqual({ ok: true });
    }
    expect(rpcCalls.map((c) => c.params.p_stage)).toEqual(["before", "after", null]);
    expect(rpcCalls.every((c) => c.name === "set_treatment_image_capture_stage")).toBe(true);
    expect(rpcCalls[0].params).toEqual({ p_image_id: "img-1", p_client_id: "c-1", p_stage: "before" });
    expect(revalidatePath).toHaveBeenLastCalledWith("/clients/c-1");
    expect(revalidatePath).toHaveBeenCalledWith("/clients/c-1/images");
  });
  it("refuses any other value BEFORE reaching the database", async () => {
    const res = await setTreatmentImageCaptureStageAction({
      imageId: "img-1",
      clientId: "c-1",
      stage: "during" as unknown as "before",
    });
    expect(res).toEqual({ ok: false, error: "Choose before or after." });
    expect(rpcCalls).toHaveLength(0);
  });
  it("a NULL result (not this client's photo, archived, or another studio) is the generic not-found", async () => {
    rpcResult = { data: null, error: null };
    expect(await setTreatmentImageCaptureStageAction({ imageId: "x", clientId: "c-1", stage: "after" })).toEqual({
      ok: false,
      error: "Treatment photo not found.",
    });
  });
  it("asks who is signed in BEFORE anything else: no practitioner, no command call", async () => {
    vi.mocked(getCurrentPractitionerWithStudio).mockRejectedValueOnce(new Error("NEXT_REDIRECT"));
    await expect(setTreatmentImageCaptureStageAction({ imageId: "x", clientId: "c-1", stage: "after" })).rejects.toThrow("NEXT_REDIRECT");
    expect(rpcCalls).toEqual([]);
  });
  it("SOURCE PIN: the action's first statement is the practitioner lookup", () => {
    const src = readFileSync(join(ROOT, DIR, "actions.ts"), "utf8");
    const at = src.indexOf("export async function setTreatmentImageCaptureStageAction(");
    expect(at, "the action exists").toBeGreaterThan(-1);
    const body = src.slice(src.indexOf("{", src.indexOf("Promise<ImageActionResult>", at)) + 1);
    expect(body.trimStart().startsWith("await getCurrentPractitionerWithStudio();")).toBe(true);
  });
  it("a database error never forwards its message", async () => {
    rpcResult = { data: null, error: { message: "Only a photo from a visit can be marked before or after." } };
    expect(await setTreatmentImageCaptureStageAction({ imageId: "x", clientId: "c-1", stage: "after" })).toEqual({
      ok: false,
      error: "Could not update the photo label.",
    });
  });
});
describe("0232 UI: the tile control", () => {
  const ctl = read("CaptureStageControl.tsx");
  const page = read("page.tsx");
  const mgr = read("TreatmentImagesManager.tsx");
  it("is offered ONLY on visit photos, on the touch-floor primitive, with generic errors", () => {
    expect(ctl).toMatch(/if \(!visitPhoto\) return null;/);
    expect(ctl).toMatch(/import \{ Button \} from "@\/components\/ui\/button";/);
    expect(ctl).not.toMatch(/<button\b/);
    expect(ctl).toMatch(/setTreatmentImageCaptureStageAction\(\{ imageId, clientId, stage: next \}\)/);
    expect(ctl).toMatch(/aria-pressed=\{stage === s\}/);
    expect(ctl).toMatch(/Clear label/);
    expect(ctl).not.toMatch(/error\.message/);
  });
  it("the result is announced in a visually hidden polite live region, with the approved copy", () => {
    expect(ctl).toMatch(/before: "Labelled Before",\s+after: "Labelled After",\s+cleared: "Label cleared",/);
    expect(ctl).toMatch(/<p className="sr-only" aria-live="polite" data-testid="capture-stage-announce">\s*\{announcement\}\s*<\/p>/);
    expect(ctl).toMatch(/setAnnouncement\(ANNOUNCE\[next \?\? "cleared"\]\);/);
  });
  it("the page marks visit photos from session_id and passes the label; the tile renders the control", () => {
    expect(page).toMatch(/practitioner_note, capture_stage,[^\n]*sessions \( started_at, record_status \)/);
    expect(page).toMatch(
      /visitPhoto:\s+m\.session_id != null &&\s+session != null &&\s+session\?\.record_status !== "finalized" &&\s+session\?\.record_status !== "void",/,
    );
    expect(page).toMatch(/captureStage: details\.kind \|\| null,/);
    expect(mgr).toMatch(
      /<CaptureStageControl clientId=\{clientId\} imageId=\{img\.id\} visitPhoto=\{img\.visitPhoto\} stage=\{img\.captureStage\} \/>/,
    );
  });
});
describe("0232 at upload: the chosen stage is applied right after the photo is recorded", () => {
  const stageCalls = () => rpcCalls.filter((c) => c.name === "set_treatment_image_capture_stage");
  it("a VISIT photo uploaded with 'before' is created, THEN labelled", async () => {
    const res = await uploadTreatmentImageAction(uploadForm({ sessionId: SESSION, captureStage: "before" }));
    expect(res).toEqual({ ok: true });
    const names = rpcCalls.map((c) => c.name);
    expect(names).toEqual(["create_treatment_image_metadata", "set_treatment_image_capture_stage"]);
    const created = rpcCalls[0].params.p_id;
    expect(stageCalls()[0].params).toEqual({ p_image_id: created, p_client_id: CLIENT, p_stage: "before" });
  });
  it("a failed label NEVER fails the upload: stored, UNLABELLED, and the result says so", async () => {
    rpcResult = { data: null, error: { message: "anything" } };
    expect(await uploadTreatmentImageAction(uploadForm({ sessionId: SESSION, captureStage: "after" }))).toEqual({
      ok: true,
      labelNotSaved: true,
    });
    rpcResult = { data: null, error: null };
    expect(await uploadTreatmentImageAction(uploadForm({ sessionId: SESSION, captureStage: "after" }))).toEqual({
      ok: true,
      labelNotSaved: true,
    });
  });
  it("no label call for a CLIENT photo, for 'not labelled', or for any other value", async () => {
    await uploadTreatmentImageAction(uploadForm({ captureStage: "before" }));
    await uploadTreatmentImageAction(uploadForm({ sessionId: SESSION }));
    await uploadTreatmentImageAction(uploadForm({ sessionId: SESSION, captureStage: "during" }));
    expect(stageCalls()).toHaveLength(0);
    expect(rpcCalls.filter((c) => c.name === "create_treatment_image_metadata")).toHaveLength(3);
  });
});
describe("0232 at upload: the panel choice", () => {
  const mgr = read("PhotoUploadForm.tsx");
  it("freezes the submitted context and stage choice until the whole upload batch finishes", () => {
    const fieldset = mgr.match(/<fieldset\b([^>]*)>([\s\S]*?)<\/fieldset>/);
    expect(fieldset, "the existing upload context fieldset").toBeTruthy();
    expect(fieldset![1]).toContain("disabled={uploading}");
    expect(fieldset![2]).toContain('name="captureStage"');
    expect(fieldset![2]).toContain('name="contextKind"');
    expect(fieldset![2]).toContain('data-testid="upload-attach-summary"');
    expect(fieldset![2]).toContain("checked={captureStage === value}");
  });
  it("sends the stage only for a visit photo, and reports an unsaved label honestly", () => {
    expect(mgr).toContain('const batchStage = canLabelUpload ? captureStage : "";');
    expect(mgr).toContain('if (details?.kind === undefined && batchStage) fd.set("captureStage", batchStage);');
    expect(readFileSync(join(ROOT, "lib/images/upload-batch.ts"), "utf8")).toMatch(/"label not saved; set it on the photo"/);
    expect(mgr).toMatch(/f\.note \? `✓ Uploaded \(\$\{f\.note\}\)` : "✓ Uploaded"/);
  });
});
describe("photo details from upload and edit", () => {
  it.each(["before", "after"])("keeps explicit Unlabelled when the upload also sends a %s fallback", async (captureStage) => {
    expect(await uploadTreatmentImageAction(uploadForm({ sessionId: SESSION, captureStage, photoKind: "" }))).toEqual({ ok: true });
    expect(rpcCalls.map(({ name }) => name)).toEqual(["create_treatment_image_metadata"]);
  });

  it("creates storage metadata and the individual photo's details in one command", async () => {
    expect(await uploadTreatmentImageAction(uploadForm({
      sessionId: SESSION, captureStage: "before", photoTitle: "  Cheek progress  ", photoKind: "after",
      photoNote: "First line\nSecond line", photoArea: "Cheek", photoSide: "left", photoTakenOn: "2026-11-17",
    }))).toEqual({ ok: true });
    expect(rpcCalls.map(({ name }) => name)).toEqual(["create_treatment_image_with_details"]);
    expect(rpcCalls[0].params).toMatchObject({
      p_client_id: CLIENT, p_session_id: SESSION, p_storage_bucket: "treatment-images", p_title: "Cheek progress",
      p_kind: "after", p_note: "First line\nSecond line", p_area: "Cheek", p_side: "left", p_taken_on: "2026-11-17",
    });
  });

  it("writes an existing photo's details without passing a studio, storage path or session change", async () => {
    expect(await updateTreatmentImageDetailsAction({
      imageId: "img-1", clientId: CLIENT, details: { title: "General view", note: "", area: "", side: "", takenOn: "", kind: "other" },
      started: { title: "Old view", note: "", area: "", side: "left", takenOn: "2026-11-17", kind: "" },
    })).toEqual({ ok: true });
    expect(rpcCalls).toEqual([{ name: "set_treatment_image_details", params: {
      p_image_id: "img-1", p_client_id: CLIENT, p_title: "General view", p_note: null, p_area: null, p_side: null, p_taken_on: null, p_kind: "other",
      p_expected: { title: "Old view", note: null, area: null, side: "left", taken_on: "2026-11-17", kind: null },
    } }]);
  });

  it("answers a stale save with the photo's current details and does not claim success", async () => {
    rpcResult = { data: null, error: { code: "HN409" } };
    photoRow = { practitioner_note: "Colleague note", photo_title: "Colleague title", capture_stage: "after", sessions: { record_status: null } };
    const blank = { title: "", note: "", area: "", side: "", takenOn: "", kind: "" } as const;
    expect(await updateTreatmentImageDetailsAction({ imageId: "img-1", clientId: CLIENT, details: { ...blank, title: "Mine" }, started: blank })).toEqual({
      ok: false, code: "stale", error: CHANGED_ELSEWHERE_MESSAGE,
      latest: { ...blank, title: "Colleague title", note: "Colleague note", kind: "after" },
    });
  });
});
describe("0232 full-size phone photo labelling", () => {
  it("offers the same visit-only label control in preview using refreshed photo state", () => {
    const mgr = read("TreatmentImagesManager.tsx");
    expect(mgr).toMatch(/const modalPhoto = modal \? images.find\(\(image\) => image.id === modal.id\) \?\? null : null;/);
    const preview = mgr.slice(mgr.indexOf('aria-label="Treatment photo preview"'));
    expect(preview).toMatch(/\{modalPhoto && \(\s*<CaptureStageControl[\s\S]*?imageId=\{modalPhoto.id\}[\s\S]*?visitPhoto=\{modalPhoto.visitPhoto\}[\s\S]*?stage=\{modalPhoto.captureStage\}/);
  });
});
describe("0232 Clear focus waits for refreshed props (4320065777)", () => {
  it("holds the clear intent when pending ends before stage props refresh", () => {
    expect(captureStageRefocusTarget("clear", "after", true, false)).toBeNull();
    expect(captureStageRefocusTarget("clear", "after", false, false)).toBeNull();
    expect(captureStageRefocusTarget("clear", null, false, false)).toBe("before");
  });
  it("restores Clear after a failed save without waiting for a nonexistent refresh", () => {
    expect(captureStageRefocusTarget("clear", "after", false, true)).toBe("clear");
    expect(captureStageRefocusTarget("clear", "after", true, true)).toBeNull();
  });
  it("keeps ordinary button focus and ignores an absent intent", () => {
    expect(captureStageRefocusTarget("before", "after", false, false)).toBe("before");
    expect(captureStageRefocusTarget("after", "before", false, false)).toBe("after");
    expect(captureStageRefocusTarget(null, null, false, false)).toBeNull();
    expect(captureStageRefocusTarget("clear", null, true, false)).toBeNull();
  });
});
describe("upload stage eligibility preserves 0159", () => {
  it.each(["session", "block"] as const)("%s rejects legacy sessions and missing selection, permits ordinary visits", (context) => {
    expect(canLabelPhotoAttachment(context, null)).toBe(false);
    for (const recordStatus of ["finalized", "void"]) {
      expect(canLabelPhotoAttachment(context, { recordStatus })).toBe(false);
    }
    for (const recordStatus of ["draft", null]) {
      expect(canLabelPhotoAttachment(context, { recordStatus })).toBe(true);
    }
    expect(canLabelPhotoAttachment("client", { recordStatus: "draft" })).toBe(false);
  });
});
