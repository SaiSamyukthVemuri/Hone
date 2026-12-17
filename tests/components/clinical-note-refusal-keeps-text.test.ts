// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");
const C = "33333333-3333-4333-8333-333333333333";
const section = { kind: "consultation" as const, label: "Consultation", description: "d", placeholder: "p", notes: [], total: 0 } as never;
const set = (el: HTMLTextAreaElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

describe("a clinical note the server refuses (PERF-12)", () => {
  it.each([
    ["without draft autosave", undefined],
    ["with draft autosave", { scope: "p:s", save: async () => ({ status: "ok", revision: 1, savedAt: "t", generation: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" }), discard: async () => ({ ok: true }) }],
  ])("keeps the typed text visible after the refusal, %s", async (_label, draftActions) => {
    const addAction = vi.fn(async () => ({ ok: false as const, code: "error" as const, error: "That did not save." }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(ClinicalNotesSection, {
          clientId: C, sections: [section], addAction: addAction as never, reviseAction: addAction as never,
          drafts: [] as never, ...(draftActions ? { draftActions: draftActions as never } : {}),
        }),
      ),
    );
    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add note")?.click();
    });
    await set(host.querySelector("textarea") as HTMLTextAreaElement, "Skin calm, mild redness at the chin.");
    await act(async () => {
      host.querySelector("form")!.requestSubmit();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(addAction).toHaveBeenCalledTimes(1);
    expect(host.textContent).toMatch(/did not save/i);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Skin calm, mild redness at the chin.");
    await act(async () => root.unmount());
    host.remove();
  });
});
