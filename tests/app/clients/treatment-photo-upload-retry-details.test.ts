// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

const upload = vi.hoisted(() => vi.fn<(fd: FormData) => Promise<unknown>>());
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ uploadTreatmentImageAction: upload }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { PhotoUploadForm } = await import("@/app/(app)/clients/[id]/images/PhotoUploadForm");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
URL.createObjectURL = () => "blob:synthetic";
URL.revokeObjectURL = () => undefined;

it("a retry sends the corrected note and the note the unanswered attempt sent", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    await act(async () => root.render(createElement(PhotoUploadForm, { clientId: "client-a" })));
    const picker = host.querySelector<HTMLInputElement>('input[aria-label="Choose treatment images"]')!;
    Object.defineProperty(picker, "files", { value: [new File(["x"], "chin.jpg", { type: "image/jpeg" })] });
    await act(async () => { picker.dispatchEvent(new Event("change", { bubbles: true })); });
    const note = (text: string) => act(async () => {
      const el = host.querySelector("textarea")!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = async () => {
      await act(async () => { host.querySelector("form")!.requestSubmit(); });
      await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    };
    await note("Left chin");
    upload.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await submit();
    expect(upload.mock.calls[0][0].has("photoSentBefore")).toBe(false);
    await note("Right chin");
    upload.mockResolvedValueOnce({ ok: false, error: "Could not store the image. Please retry." });
    await submit();
    await note("Right chin, two spots");
    upload.mockResolvedValueOnce({ ok: true });
    await submit();
    const [first, , third] = upload.mock.calls.map(([fd]) => fd);
    expect(third.get("uploadId")).toBe(first.get("uploadId"));
    expect(third.get("photoNote")).toBe("Right chin, two spots");
    expect(JSON.parse(third.get("photoSentBefore") as string)).toEqual({ title: "", note: "Left chin", area: "", side: "", takenOn: "", kind: "" });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
