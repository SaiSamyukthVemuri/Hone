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
    const keys: FormDataEntryValue[] = [];
    const addAction = vi.fn(async (fd: FormData) => {
      keys.push(...fd.getAll("submission_id"));
      return { ok: false as const, code: "error" as const, error: "That did not save." };
    });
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
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Skin calm, mild redness at the chin.");
    await act(async () => root.unmount());
    host.remove();
  });

  it("keeps the revised text after a refusal instead of falling back to the stored note", async () => {
    const stored = {
      id: "77777777-7777-4777-8777-777777777777", client_id: C, studio_id: "s", practitioner_id: "p", kind: "consultation",
      body: "STORED NOTE TEXT", areas: [], occurred_at: "2026-11-01T00:00:00Z", created_at: "2026-11-01T00:00:00Z",
      supersedes_note_id: null, author_name: "P", is_superseded: false,
    };
    const reviseAction = vi.fn(async () => ({ ok: false as const, code: "error" as const, error: "That did not save." }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () =>
      root.render(
        createElement(ClinicalNotesSection, {
          clientId: C,
          sections: [{ kind: "consultation", label: "Consultation", description: "d", placeholder: "p", notes: [stored], total: 1 } as never],
          addAction: reviseAction as never, reviseAction: reviseAction as never, drafts: [] as never,
        }),
      ),
    );
    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Revise current")?.click();
    });
    await set(host.querySelector("textarea") as HTMLTextAreaElement, "REVISED: redness settled by day two.");
    await act(async () => {
      host.querySelector("form")!.requestSubmit();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(reviseAction).toHaveBeenCalledTimes(1);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("REVISED: redness settled by day two.");
    await act(async () => root.unmount());
    host.remove();
  });
});
