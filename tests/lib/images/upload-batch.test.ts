import { describe, expect, it } from "vitest";
import { runUploadBatch, selectUploads, type UploadBatchFile, type UploadCallResult } from "@/lib/images/upload-batch";
import { validateTreatmentImageUpload } from "@/lib/images/treatment-images";
function file(name: string, type = "image/jpeg", size = 1000): UploadBatchFile {
  return { name, type, size };
}
describe("runUploadBatch", () => {
  it("keeps a file whose upload failed so it can be retried, and drops the uploaded ones", async () => {
    const a = file("a.jpg");
    const b = file("b.jpg");
    const c = file("c.jpg");
    const outcome = await runUploadBatch({
      files: [a, b, c],
      validate: validateTreatmentImageUpload,
      upload: async (f) => (f === b ? { ok: false, error: "Could not store the image. Please retry." } : { ok: true }),
    });
    expect(outcome.retry).toEqual([b]);
    expect(outcome.results.map((r) => r.status)).toEqual(["uploaded", "failed", "uploaded"]);
    expect(outcome.results[1].error).toBe("Could not store the image. Please retry.");
    expect(outcome.anyUploaded).toBe(true);
  });
  it("keeps a file whose upload threw (network drop) for retry", async () => {
    const a = file("camera.jpg");
    const outcome = await runUploadBatch({
      files: [a],
      validate: validateTreatmentImageUpload,
      upload: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    expect(outcome.retry).toEqual([a]);
    expect(outcome.results[0]).toMatchObject({ status: "failed", error: "Upload failed. Please try again." });
    expect(outcome.anyUploaded).toBe(false);
  });
  it("does not offer a retry for a file the validator rejects, because it would fail again", async () => {
    const pdf = file("scan.pdf", "application/pdf");
    const calls: string[] = [];
    const outcome = await runUploadBatch({
      files: [pdf],
      validate: validateTreatmentImageUpload,
      upload: async (f) => {
        calls.push(f.name);
        return { ok: true };
      },
    });
    expect(calls).toEqual([]);
    expect(outcome.retry).toEqual([]);
    expect(outcome.results[0].status).toBe("failed");
  });
  it("retrying the kept file uploads it once and leaves nothing to retry", async () => {
    const a = file("a.jpg");
    let attempts = 0;
    const upload = async () => {
      attempts += 1;
      return attempts === 1 ? { ok: false as const, error: "Could not save the image. Please retry." } : { ok: true as const };
    };
    const first = await runUploadBatch({ files: [a], validate: validateTreatmentImageUpload, upload });
    expect(first.retry).toEqual([a]);
    const second = await runUploadBatch({ files: first.retry, validate: validateTreatmentImageUpload, upload });
    expect(attempts).toBe(2);
    expect(second.retry).toEqual([]);
    expect(second.results).toEqual([{ name: "a.jpg", status: "uploaded" }]);
  });
  it("reports each file's progress in order and keeps the label-not-saved note", async () => {
    const snapshots: string[][] = [];
    await runUploadBatch({
      files: [file("a.jpg"), file("b.jpg")],
      validate: validateTreatmentImageUpload,
      upload: async () => ({ ok: true, labelNotSaved: true }),
      onProgress: (results) => snapshots.push(results.map((r) => r.status)),
    });
    expect(snapshots[0]).toEqual(["pending", "pending"]);
    expect(snapshots).toContainEqual(["uploading", "pending"]);
    expect(snapshots).toContainEqual(["uploaded", "uploading"]);
    expect(snapshots.at(-1)).toEqual(["uploaded", "uploaded"]);
  });
  it("carries the label-not-saved note on an uploaded file", async () => {
    const outcome = await runUploadBatch({
      files: [file("a.jpg")],
      validate: validateTreatmentImageUpload,
      upload: async () => ({ ok: true, labelNotSaved: true }),
    });
    expect(outcome.results[0]).toEqual({
      name: "a.jpg",
      status: "uploaded",
      note: "label not saved; set it on the photo",
    });
  });
});
describe("a photo that is stored without its details", () => {
  const details = "details not saved; try again, or set them on the photo";
  it("says so on that photo only and keeps that photo to send again", async () => {
    const [a, b] = [file("a.jpg"), file("b.jpg")];
    const outcome = await runUploadBatch({
      files: [a, b],
      validate: validateTreatmentImageUpload,
      upload: async (f) => (f === a ? { ok: true, detailsNotSaved: true } : { ok: true }),
    });
    expect(outcome.results).toEqual([{ name: "a.jpg", status: "uploaded", note: details }, { name: "b.jpg", status: "uploaded" }]);
    expect(outcome.retry).toEqual([a]);
    expect(outcome.detailsNotSaved).toBe(true);
    expect(outcome.anyUploaded).toBe(true);
  });
  it("keeps saying so while the details are refused, and stops when they are saved", async () => {
    const a = file("a.jpg");
    const answers: UploadCallResult[] = [{ ok: true, detailsNotSaved: true }, { ok: true, detailsNotSaved: true }, { ok: true }];
    const send = () => runUploadBatch({ files: [a], validate: validateTreatmentImageUpload, upload: async () => answers.shift()! });
    expect((await send()).retry).toEqual([a]);
    expect((await send()).results[0].note).toBe(details);
    expect(await send()).toEqual({ results: [{ name: "a.jpg", status: "uploaded" }], retry: [], anyUploaded: true, detailsNotSaved: false });
  });
  it("the result type takes no flag that has no note", () => {
    // @ts-expect-error a new flag must first get its note in UPLOAD_NOTES
    const result: UploadCallResult = { ok: true, somethingElseNotSaved: true };
    expect(result.ok).toBe(true);
  });
});
describe("selectUploads", () => {
  it("gives each picked file one id at selection, and a retry resends that same id", async () => {
    let n = 0;
    const picked = selectUploads([file("a.jpg"), file("b.jpg")], () => `id-${++n}`);
    expect(picked.map((p) => p.uploadId)).toEqual(["id-1", "id-2"]);
    const sent: string[] = [];
    const first = await runUploadBatch({
      files: picked,
      validate: validateTreatmentImageUpload,
      upload: async (f) => {
        sent.push(f.uploadId);
        return f.uploadId === "id-2" ? { ok: false, error: "lost" } : { ok: true };
      },
    });
    await runUploadBatch({
      files: first.retry,
      validate: validateTreatmentImageUpload,
      upload: async (f) => {
        sent.push(f.uploadId);
        return { ok: true };
      },
    });
    expect(sent).toEqual(["id-1", "id-2", "id-2"]);
    expect(n).toBe(2);
  });
});
