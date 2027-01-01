// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const DELETED = "This visit was deleted, so this was not saved. Copy any text you want to keep before you leave this page.";
const h = vi.hoisted(() => ({ refuse: vi.fn() }));
vi.mock("next/navigation", () => ({
  unstable_rethrow: vi.fn(), useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(), usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({ addElectrolysisEntryAction: h.refuse, editSessionStartedAtAction: h.refuse }));
h.refuse.mockResolvedValue({ ok: false, code: "not_persisted", error: DELETED });

const { act, createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { NextVisitNoteForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/NextVisitNoteForm");
const { EditSessionStartedAt } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/EditSessionStartedAt");
const { RemovePassButton } = await import("@/components/remove-pass-button");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;
afterEach(async () => {
  await act(async () => root?.unmount());
  host.remove();
});
async function mount(el: ReturnType<typeof createElement>) {
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root!.render(el));
}
const press = (name: string) => act(async () => [...host.querySelectorAll("button")].find((b) => b.textContent === name)!.click());
async function type(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("a refusal for a deleted visit keeps what was typed", () => {
  it("next-visit note", async () => {
    await mount(createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "", action: h.refuse }));
    await type(host.querySelector("textarea")!, "start lower next time");
    await press("Save note");
    expect(host.textContent).toContain(DELETED);
    expect(host.querySelector("textarea")!.value).toBe("start lower next time");
  });

  it("start time", async () => {
    await mount(createElement(EditSessionStartedAt, { sessionId: "s1", clientId: "c1", startedAtIso: "2026-11-02T15:00:00.000Z" }));
    await press("Edit time");
    await type(host.querySelector("input")!, "2026-11-02T10:30");
    await press("Save");
    expect(host.textContent).toContain(DELETED);
    expect(host.querySelector("input")!.value).toBe("2026-11-02T10:30");
  });

  it("removing a pass shows the refusal in place instead of replacing the page", async () => {
    await mount(createElement(RemovePassButton, { action: h.refuse, entryId: "e1", sessionId: "s1", clientId: "c1" }));
    await press("Remove pass");
    const reason = () => host.querySelector<HTMLInputElement>('input[name="reason"]')!;
    await type(reason(), "entered twice");
    await press("Remove pass");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe(DELETED);
    expect(reason().value).toBe("entered twice");
  });
});
