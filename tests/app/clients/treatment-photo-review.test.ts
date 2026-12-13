// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { photoDetailsFromRow } from "@/app/(app)/clients/[id]/images/photo-details";

const upload = vi.hoisted(() => vi.fn<(form: FormData) => Promise<{ ok: true }>>().mockResolvedValue({ ok: true }));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({
  uploadTreatmentImageAction: upload,
  getTreatmentImageSignedUrlAction: vi.fn(async () => ({ ok: true, url: "https://storage.invalid/full.jpg" })),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { PhotoUploadForm } = await import("@/app/(app)/clients/[id]/images/PhotoUploadForm");
const { TreatmentImagesManager } = await import("@/app/(app)/clients/[id]/images/TreatmentImagesManager");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
function mount(content: ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(content));
}
function change(select: HTMLSelectElement, value: string) {
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  upload.mockClear();
});

it.each(["before", "after"])("keeps a per-photo Unlabelled choice with a %s batch label", async (batchStage) => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:synthetic-photo"; }
    static revokeObjectURL() {}
  });
  mount(createElement(PhotoUploadForm, { clientId: "client-a", sessionOptions: [{
    id: "visit-a", startedAt: "2026-11-17T12:00:00Z", recordStatus: "draft", blocks: [],
  }] }));
  act(() => host.querySelector<HTMLInputElement>('input[name="contextKind"][value="session"]')!.click());
  change(host.querySelector("select")!, "visit-a");
  act(() => host.querySelector<HTMLInputElement>(`input[name="captureStage"][value="${batchStage}"]`)!.click());
  const fileInput = host.querySelector<HTMLInputElement>('input[type="file"][name="file"]')!;
  const files = ["unlabelled.png", "default.png", "titled.png"].map((name) => new File(["synthetic"], name, { type: "image/png" }));
  act(() => {
    Object.defineProperty(fileInput, "files", { value: files });
    fileInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const [first, , third] = host.querySelectorAll<HTMLElement>('[aria-label="Selected photos"] [role="listitem"]');
  const unlabelled = first.querySelector("select")!;
  expect(unlabelled.value).toBe("attachment");
  change(unlabelled, "");
  const title = third.querySelector<HTMLInputElement>("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Gallery title");
    title.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

  const forms = new Map(upload.mock.calls.map(([form]) => [(form.get("file") as File).name, form]));
  expect(forms.size).toBe(3);
  expect(forms.get("unlabelled.png")?.get("photoKind")).toBe("");
  expect(forms.get("unlabelled.png")?.has("captureStage")).toBe(false);
  expect(forms.get("default.png")?.get("captureStage")).toBe(batchStage);
  expect(forms.get("titled.png")?.get("photoTitle")).toBe("Gallery title");
  expect(forms.get("titled.png")?.get("photoKind")).toBe(batchStage);
});

it("updates the open preview from refreshed gallery details, including a cleared label", async () => {
  const original = {
    id: "photo-a", clientScope: true, visitPhoto: false, captureStage: null, sessionDate: null,
    createdAt: "2026-11-17T12:00:00Z", previewUrl: "https://storage.invalid/photo.jpg", thumbUrl: null,
    scopeLabel: "Client photo", areaLabel: "Cheek · Left", note: null,
    details: photoDetailsFromRow({ photo_area: "Cheek", photo_side: "left" }), history: null,
  };
  const view = (areaLabel: string | null) => createElement(TreatmentImagesManager, { clientId: "client-a", images: [{ ...original, areaLabel }] });
  mount(view(original.areaLabel));
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="View larger treatment photo"]')!.click());
  const preview = () => host.querySelector('[role="dialog"]')!;
  expect(preview().textContent).toContain("Cheek · Left");
  act(() => root.render(view("Jaw · Right")));
  expect(preview().textContent).toContain("Jaw · Right");
  expect(preview().textContent).not.toContain("Cheek · Left");
  act(() => root.render(view(null)));
  expect(preview().textContent).not.toMatch(/Jaw · Right|Cheek · Left/);
});
