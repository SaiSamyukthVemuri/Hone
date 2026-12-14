// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { photoPresentationDetails } from "@/app/(app)/clients/[id]/images/photo-details";

const save = vi.hoisted(() => vi.fn(async () => ({ ok: true })));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ updateTreatmentImageDetailsAction: save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const { PhotoDetailsEditor } = await import("@/app/(app)/clients/[id]/images/PhotoDetailsEditor");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("opens an independent editable note on a finalized photo and displays the original clinical details", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    const { details, history } = photoPresentationDetails({ capture_stage: "before", practitioner_note: "Original chart note" }, "finalized");
    act(() => root.render(createElement(PhotoDetailsEditor, { clientId: "client-a", imageId: "photo-a", details, history })));
    expect(host.querySelector("summary")?.textContent).toBe("Original chart details");
    expect(host.textContent).toContain("Original chart note");
    expect(host.textContent).toContain("Originally labelled Before");
    act(() => host.querySelector("button")?.click());
    const note = host.querySelector("textarea")!;
    expect(note.value).toBe("");
    const selects = [...host.querySelectorAll("select")];
    expect(selects.map((select) => select.labels?.[0]?.textContent)).toEqual(["Photo type", "Side"]);
    const photoType = selects.find((select) => select.labels?.[0]?.textContent === "Photo type")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Gallery note\nSecond line");
      note.dispatchEvent(new Event("input", { bubbles: true }));
      photoType.value = "other";
      photoType.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLFormElement>("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(save).toHaveBeenCalledWith({ clientId: "client-a", imageId: "photo-a", details: {
      title: "", note: "Gallery note\nSecond line", area: "", side: "", takenOn: "", kind: "other",
    } });
    expect(host.textContent).toContain("Original chart note");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
