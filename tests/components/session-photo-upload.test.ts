// @vitest-environment jsdom
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ uploadTreatmentImageAction: vi.fn() }));

import {
  SessionPhotoUpload,
  uploadSessionPhotos,
} from "@/app/(app)/clients/[id]/sessions/[sessionId]/SessionPhotoUpload";

const file = (name: string, type: string, size = 1024) => ({ name, type, size }) as unknown as File;

describe("Charting V11: session photo upload from the chart", () => {
  it("sends each photo through the existing visit-photo action, tied to this client and this visit", async () => {
    const sent: Record<string, unknown>[] = [];
    const upload = vi.fn(async (fd: FormData) => {
      sent.push(Object.fromEntries(fd.entries()));
      return { ok: true as const };
    });
    let n = 0;
    const out = await uploadSessionPhotos({
      files: [file("before.jpg", "image/jpeg"), file("after.png", "image/png")],
      clientId: "client-1",
      sessionId: "session-1",
      upload,
      makeId: () => `00000000-0000-4000-8000-00000000000${++n}`,
    });
    expect(upload).toHaveBeenCalledTimes(2);
    expect(sent.map(({ clientId, sessionId, uploadId }) => ({ clientId, sessionId, uploadId }))).toEqual([
      { clientId: "client-1", sessionId: "session-1", uploadId: "00000000-0000-4000-8000-000000000001" },
      { clientId: "client-1", sessionId: "session-1", uploadId: "00000000-0000-4000-8000-000000000002" },
    ]);
    expect(sent.every((s) => !("sessionBlockId" in s))).toBe(true);
    expect(out.anyUploaded).toBe(true);
    expect(out.retry).toEqual([]);
  });

  it("refuses a non-image before it is sent, and keeps a failed upload for retry with the same upload id", async () => {
    const upload = vi.fn(async () => ({ ok: false as const, error: "Could not upload the image." }));
    const out = await uploadSessionPhotos({
      files: [file("notes.pdf", "application/pdf"), file("chin.webp", "image/webp")],
      clientId: "client-1",
      sessionId: "session-1",
      upload,
      makeId: () => "00000000-0000-4000-8000-0000000000aa",
    });
    expect(upload).toHaveBeenCalledTimes(1);
    expect(out.results.map((r) => r.status)).toEqual(["failed", "failed"]);
    expect(out.results[0].error).toBe("Only JPEG, PNG, or WebP images are allowed.");
    expect(out.retry.map((r) => [r.name, r.uploadId])).toEqual([["chin.webp", "00000000-0000-4000-8000-0000000000aa"]]);
    expect(out.anyUploaded).toBe(false);
  });

  it("renders an image-only, multi-file Upload photos control", () => {
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(h(SessionPhotoUpload, { clientId: "client-1", sessionId: "session-1" }));
    const input = el.querySelector<HTMLInputElement>('input[type="file"]')!;
    expect(input.accept).toBe("image/jpeg,image/png,image/webp");
    expect(input.multiple).toBe(true);
    expect(el.textContent).toContain("Upload photos");
    expect(el.textContent).toContain("Add treatment photos taken during this visit.");
    expect(el.textContent).toContain("Choose images from your device. JPG, PNG, WebP, up to 15 MB each.");
  });

  it("is rendered in the chart's Session photos section", () => {
    const page = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/page.tsx", "utf8");
    expect(page).toMatch(/<div id="chart-photos"[\s\S]*?<SessionPhotoUpload clientId=\{id\} sessionId=\{session\.id\} \/>/);
  });
});

it("retains a failed photo across another selection, retries only its original ID, and clears on visit change", async () => {
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { uploadTreatmentImageAction } = await import("@/app/(app)/clients/[id]/images/actions");
  const upload = vi.mocked(uploadTreatmentImageAction);
  upload.mockRejectedValueOnce(new Error("lost reply")).mockResolvedValueOnce({ ok: true }).mockRejectedValue(new Error("offline"));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  const show = (sessionId: string) => act(() => root.render(h(SessionPhotoUpload, { clientId: "c", sessionId })));
  async function pick(name: string) {
    const input = el.querySelector("input")!;
    Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], name, { type: "image/png" })] });
    await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  }
  try {
    await show("one");
    await pick("first.png");
    await pick("second.png");
    expect(el.textContent).toContain("Retry 1 photo");
    await act(async () => { el.querySelector("button")!.click(); });
    expect(upload).toHaveBeenCalledTimes(3);
    const ids = upload.mock.calls.map(([fd]) => fd.get("uploadId"));
    expect(ids[2]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
    await show("two");
    expect(el.textContent).not.toContain("Retry");
    expect(el.textContent).not.toContain("first.png");
  } finally {
    await act(() => root.unmount());
    vi.unstubAllGlobals();
    upload.mockReset();
  }
});
