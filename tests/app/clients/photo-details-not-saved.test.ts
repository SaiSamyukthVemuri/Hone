// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { UploadCallResult } from "@/lib/images/upload-batch";

const upload = vi.hoisted(() => vi.fn<(form: FormData) => Promise<UploadCallResult>>());
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ uploadTreatmentImageAction: upload }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { PhotoUploadForm } = await import("@/app/(app)/clients/[id]/images/PhotoUploadForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL() { return "blob:synthetic-photo"; }
    static revokeObjectURL = vi.fn();
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(createElement(PhotoUploadForm, { clientId: "client-a", sessionOptions: [{
    id: "visit-a", startedAt: "2026-11-17T12:00:00Z", recordStatus: "draft", blocks: [],
  }] })));
  act(() => host.querySelector<HTMLInputElement>('input[name="contextKind"][value="session"]')!.click());
  const visit = host.querySelector("select")!;
  act(() => { visit.value = "visit-a"; visit.dispatchEvent(new Event("change", { bubbles: true })); });
  pick([new File(["synthetic"], "cheek.png", { type: "image/png" })]);
  type(title()!, "Day one");
  type(note()!, "Left cheek");
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  upload.mockReset();
});
const photo = () => host.querySelector<HTMLElement>('[aria-label="Selected photos"] [role="listitem"]');
const title = () => photo()?.querySelector<HTMLInputElement>("input:not([type])");
const note = () => photo()?.querySelector("textarea");
function pick(files: File[]) {
  const picker = host.querySelector<HTMLInputElement>('input[name="file"]')!;
  act(() => {
    Object.defineProperty(picker, "files", { value: files, configurable: true });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
function type(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const submit = () => act(async () => { host.querySelector("form")!.requestSubmit(); });
const sent = (i: number) => Object.fromEntries([...upload.mock.calls[i][0].entries()].filter(([k]) => k !== "file"));
function expectKept() {
  expect(host.textContent).toContain("Uploaded (details not saved; try again, or set them on the photo)");
  expect(title()?.value).toBe("Day one");
  expect(note()?.value).toBe("Left cheek");
  expect(host.textContent).toContain("1 image not finished yet");
  expect(host.textContent).not.toMatch(/not uploaded yet|failed upload/);
}

it("keeps the lazy preview and typed details through a lost answer and a failed save for the same photo and visit", async () => {
  upload.mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce({ ok: true, detailsNotSaved: true })
    .mockResolvedValueOnce({ ok: true });
  const preview = () => photo()?.querySelector("img");
  expect(preview()?.getAttribute("loading")).toBe("lazy");
  expect(preview()).toMatchObject({ src: "blob:synthetic-photo", alt: "" });
  await submit();
  expect(host.textContent).toContain("1 image not uploaded yet");
  await submit();
  expectKept();
  expect(preview()?.src).toBe("blob:synthetic-photo");
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  await submit();
  expect(sent(2)).toMatchObject({ sessionId: "visit-a", photoTitle: "Day one", photoNote: "Left cheek" });
  expect(sent(2)).toEqual(sent(1));
  expect(photo()).toBeNull();
  expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:synthetic-photo");
  expect(host.textContent).not.toContain("details not saved");
});

it("details someone else changed first stay typed, and every further try still names what this photo started with", async () => {
  upload.mockResolvedValue({ ok: true, detailsNotSaved: true });
  await submit();
  expectKept();
  const started = JSON.stringify({ title: "Day one", note: "Left cheek", area: "", side: "", takenOn: "", kind: "" });
  await submit();
  expectKept();
  expect(sent(1).photoSentBefore).toBe(started);
  type(title()!, "Day two");
  await submit();
  expect(sent(2)).toMatchObject({ photoTitle: "Day two", photoSentBefore: started });
  expect(title()?.value).toBe("Day two");
});

it("keeps the right edits when replacing and removing photos with the same name", async () => {
  const files = ["left", "right"].map((data) => new File([data], "cheek.png", { type: "image/png" }));
  pick(files);
  expect(title()?.value).toBe("");
  expect(note()?.value).toBe("");
  type(title()!, "Left");
  const second = host.querySelectorAll<HTMLElement>('[role="listitem"]')[1];
  const kind = second.querySelector("select")!;
  act(() => { kind.value = "after"; kind.dispatchEvent(new Event("change", { bubbles: true })); });
  const field = second.querySelector<HTMLInputElement>("input")!;
  field.focus();
  type(field, "Right");
  expect(document.activeElement).toBe(field);
  expect(title()?.value).toBe("Left");
  act(() => photo()!.querySelector("button")!.click());
  expect(title()).toBe(field);
  expect(kind.value).toBe("after");
  type(note()!, "Follow-up");

  const pending = Promise.withResolvers<UploadCallResult>();
  upload.mockReturnValueOnce(pending.promise);
  await submit();
  expect(field.matches(":disabled")).toBe(true);
  expect(photo()!.querySelector("button")!.disabled).toBe(true);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(upload.mock.calls[0][0].get("file")).toBe(files[1]);
  expect(sent(0)).toMatchObject({ photoTitle: "Right", photoNote: "Follow-up", photoKind: "after", sessionId: "visit-a" });
  await act(async () => pending.resolve({ ok: true }));
  expect(photo()).toBeNull();
});
