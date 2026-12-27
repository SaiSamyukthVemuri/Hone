// @vitest-environment jsdom
import { Component, act, createElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { redirect } from "next/navigation";
import { expect, it, vi } from "vitest";
import { photoPresentationDetails } from "@/app/(app)/clients/[id]/images/photo-details";

const save = vi.hoisted(() => vi.fn<(input: Record<string, unknown>) => Promise<unknown>>(async () => ({ ok: true })));
vi.mock("@/app/(app)/clients/[id]/images/actions", () => ({ updateTreatmentImageDetailsAction: save }));
vi.mock("next/navigation", async (orig) => ({ ...(await orig<object>()), useRouter: () => ({ refresh: vi.fn() }) }));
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
    }, started: { title: "", note: "", area: "", side: "", takenOn: "", kind: "before" } });
    expect(host.textContent).toContain("Original chart note");
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps the typed text when someone else saved first, shows their details, then saves over them on purpose", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    const { details, history } = photoPresentationDetails({ photo_title: "Start" }, null);
    const latest = { ...details, title: "Colleague title", note: "Colleague note" };
    save.mockReset().mockResolvedValueOnce({ ok: false, code: "stale", error: "Someone else changed this", latest }).mockResolvedValue({ ok: true });
    act(() => root.render(createElement(PhotoDetailsEditor, { clientId: "client-a", imageId: "photo-a", details, history })));
    act(() => host.querySelector("button")?.click());
    const title = host.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title, "Mine");
      title.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = () => act(async () => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
    await submit();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Someone else changed this");
    expect(host.querySelector("input")!.value).toBe("Mine");
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Load latest")!.click());
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Colleague note");
    await submit();
    expect(save.mock.calls.map(([input]) => input.started)).toEqual([details, latest]);
    expect(host.querySelector("form")).toBeNull();
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

class Boundary extends Component<{ children?: ReactNode }, { error: { digest?: string } | null }> {
  state = { error: null as { digest?: string } | null };
  static getDerivedStateFromError(error: { digest?: string }) { return { error }; }
  render() { return this.state.error ? createElement("p", { "data-boundary": this.state.error.digest ?? "crash" }) : this.props.children; }
}

it.each([
  ["a lost connection", () => { throw new TypeError("Failed to fetch"); }, /may not have saved/, null],
  ["a sign-in page instead of an answer", () => { throw new Error("An unexpected response was received from the server."); }, /did not save.*signed in/, null],
  ["a Next.js redirect", () => redirect("/login"), null, /^NEXT_REDIRECT;.*\/login/],
] as const)("a save that rejects: %s", async (_name, reject, message, boundary) => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    save.mockReset().mockImplementation(async () => reject());
    const { details } = photoPresentationDetails({}, null);
    await act(async () => root.render(createElement(Boundary, null, createElement(PhotoDetailsEditor, { clientId: "client-a", imageId: "photo-a", details }))));
    act(() => host.querySelector("button")?.click());
    const note = host.querySelector("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(note, "Typed note");
      note.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    if (boundary) {
      expect(host.querySelector<HTMLElement>("[data-boundary]")?.dataset.boundary).toMatch(boundary);
    } else {
      expect(host.querySelector("[data-boundary]")).toBeNull();
      expect(host.querySelector("textarea")!.value).toBe("Typed note");
      expect(host.querySelector('[role="alert"]')!.textContent).toMatch(message!);
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
