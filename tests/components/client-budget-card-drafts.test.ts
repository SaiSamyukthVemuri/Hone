// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { ClientBudgetCard } = await import("@/components/client-budget-card");
const { endIdentity } = await import("@/lib/note-drafts/draft-registry");
const C = "33333333-3333-4333-8333-333333333333";
const G1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const G2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const key = { clientId: C, kind: "budget" as const, target: "current" };
afterEach(() => endIdentity());
async function mount(draft: unknown, save: (i: unknown) => Promise<unknown>, discard: () => Promise<{ ok: boolean }> = async () => ({ ok: true }), action: (fd: FormData) => Promise<unknown> = async () => ({ ok: true as const })) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(ClientBudgetCard, {
        clientId: C, initial: { budgetLevel: null, budgetNotes: "" }, action: action as never,
        draft: draft as never, draftActions: { scope: "p:s", save: save as never, discard: discard as never },
      }),
    ),
  );
  await openEdit(host);
  return { host, root };
}
// The card reads as a compact summary until Edit (the approved profile design); a restored draft opens it already editing.
async function openEdit(host: HTMLElement) {
  const edit = host.querySelector<HTMLButtonElement>('button[aria-label="Edit budget"]');
  if (edit) await act(async () => edit.click());
}
const btn = (host: HTMLElement, text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) as HTMLElement | undefined;
describe("thread 5: a discard does not start an autosave", () => {
  it("discarding a draft that had a level resets the chip and sends NOTHING; a real chip press afterwards DOES autosave", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 }));
    const stored = { key, fields: { budget_level: "somewhat_limited", budget_notes: "n" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount(stored, save);
    await act(async () => { btn(host, "Discard draft")?.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(save).not.toHaveBeenCalled();
    await act(async () => { btn(host, "No stated limit")?.click(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(save).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});
describe("thread 17: Use theirs keeps the local version recoverable", () => {
  it("after Use theirs the person's own version stays on screen until dismissed", async () => {
    vi.useFakeTimers();
    const save = vi.fn(async () => ({ status: "conflict", revision: 4, fields: { budget_level: "no_stated_limit", budget_notes: "THEIR NOTES" }, savedAt: "t", generation: G2 }));
    const { host, root } = await mount(null, save);
    const area = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(area, "MY LOCAL NOTES");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    await act(async () => { btn(host, "Use theirs")?.click(); });
    await act(async () => { [...document.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Use theirs").pop()?.click(); });
    const kept = host.querySelector('[data-testid="budget-draft-your-version"]');
    expect(kept?.textContent).toContain("MY LOCAL NOTES");
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("THEIR NOTES");
    await act(async () => { (btn(host, "Dismiss"))?.click(); });
    expect(host.querySelector('[data-testid="budget-draft-your-version"]')).toBeNull();
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});
describe("sign-out ends the draft identity", () => {
  it.each(["app/(app)/AccountMenu.tsx", "app/(app)/MobileMenu.tsx"])("%s calls endIdentity() in the sign-out form's onSubmit (not an onClick)", (file) => {
    const src = readFileSync(join(process.cwd(), file), "utf8");
    expect(src).toMatch(/endIdentity\(\)/);
    const i = src.indexOf("onSubmit={");
    expect(i).toBeGreaterThan(-1);
    expect(src.slice(i, i + 900)).toContain("endIdentity()");
    expect(src).not.toMatch(/onClick=\{[^}]*endIdentity/);
  });
});
describe("r4 (Codex P2): the card cannot be edited while its Save is pending", () => {
  it("the notes and the level chips are locked from submit until the answer, and nothing typed then reaches the draft", async () => {
    vi.useFakeTimers();
    let answer!: (r: unknown) => void;
    const action = vi.fn(() => new Promise<unknown>((r) => (answer = r)));
    const save = vi.fn(async (_i: unknown) => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 }));
    const { host, root } = await mount(null, save, undefined, action);
    const area = host.querySelector("textarea") as HTMLTextAreaElement;
    const type = async (v: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, v);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    await type("submitted text");
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(action).toHaveBeenCalledTimes(1);
    expect(area.readOnly).toBe(true);
    for (const chip of host.querySelectorAll('[role="group"] button')) expect((chip as HTMLButtonElement).disabled).toBe(true);
    await type("edit made after submit");
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    const sent = save.mock.calls.map((c) => JSON.stringify(c[0]));
    expect(sent.some((x) => x.includes("edit made after submit"))).toBe(false);
    await act(async () => { answer({ ok: true }); });
    expect(host.querySelector('[data-testid="budget-summary"]')).not.toBeNull();
    await openEdit(host);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(false);
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});
describe("r4 (Codex P2): the budget card is locked while a Discard is pending", () => {
  it("notes are read-only and the chips disabled until the answer; an edit that still arrives is not queued; a failed discard leaves the card unchanged", async () => {
    vi.useFakeTimers();
    let answer!: (r: { ok: boolean }) => void;
    const discard = () => new Promise<{ ok: boolean }>((r) => (answer = r));
    const save = vi.fn(async (_i: unknown) => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 }));
    const stored = { key, fields: { budget_level: "somewhat_limited", budget_notes: "STORED" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount(stored, save, discard);
    const area = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { btn(host, "Discard draft")?.click(); });
    expect(area.readOnly).toBe(true);
    for (const chip of host.querySelectorAll('[role="group"] button')) expect((chip as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "TYPED DURING DISCARD");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(save.mock.calls.some((c) => JSON.stringify(c[0]).includes("TYPED DURING DISCARD"))).toBe(false);
    await act(async () => { answer({ ok: false }); });
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(save.mock.calls.some((c) => JSON.stringify(c[0]).includes("TYPED DURING DISCARD"))).toBe(true);
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});
describe("r4 (Insurance final1716): budget Discard buttons are disabled while discarding, and the current text reaches the saver after a failed one", () => {
  it("Discard is disabled during a slow Discard; text that reached the form meanwhile is sent after a FAILED discard", async () => {
    vi.useFakeTimers();
    let answer!: (r: { ok: boolean }) => void;
    const discard = () => new Promise<{ ok: boolean }>((r) => (answer = r));
    const save = vi.fn(async (_i: unknown) => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 }));
    const stored = { key, fields: { budget_level: "somewhat_limited", budget_notes: "STORED" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount(stored, save, discard);
    const area = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => { btn(host, "Discard draft")?.click(); });
    expect((btn(host, "Discard draft") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "TYPED IN THE LAST FRAME");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => { answer({ ok: false }); });
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("TYPED IN THE LAST FRAME");
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(save.mock.calls.some((c) => JSON.stringify(c[0]).includes("TYPED IN THE LAST FRAME"))).toBe(true);
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
});
describe("r4 (Codex P2): the budget card when drafts could not be loaded", () => {
  it("shows the fixed notice, starts no autosave, names no generation, and the Save still goes through", async () => {
    vi.useFakeTimers();
    const action = vi.fn(async () => ({ ok: true as const }));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClientBudgetCard, { clientId: C, initial: { budgetLevel: null, budgetNotes: "" }, action: action as never, draftsUnavailable: true })));
    await openEdit(host);
    expect(host.querySelector('[data-testid="note-drafts-unavailable"]')?.textContent).toMatch(/Reload this page before you write/);
    const area = host.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, "some budget note");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect((host.querySelector('input[name="draft_generation"]') as HTMLInputElement).value).toBe("");
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(action).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    await act(async () => root.unmount());
  });
  it("a normal read shows no notice", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(createElement(ClientBudgetCard, { clientId: C, initial: { budgetLevel: null, budgetNotes: "" }, action: (async () => ({ ok: true as const })) as never })));
    expect(host.querySelector('[data-testid="note-drafts-unavailable"]')).toBeNull();
    await act(async () => root.unmount());
  });
});
describe("r4 (Codex P2): the saved text stays in the box after a successful Save", () => {
  it("after Save budget succeeds the notes box holds what was saved, not the text the card opened with (with autosave on and off)", async () => {
    for (const withDrafts of [true, false]) {
      const action = vi.fn(async () => ({ ok: true as const }));
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () =>
        root.render(createElement(ClientBudgetCard, {
          clientId: C, initial: { budgetLevel: null, budgetNotes: "OPENED WITH" }, action: action as never,
          ...(withDrafts ? { draft: null, draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 })) as never, discard: (async () => ({ ok: true })) as never } } : {}),
        })),
      );
      const area = () => host.querySelector("textarea") as HTMLTextAreaElement;
      expect(host.querySelector('[data-testid="budget-summary"]')?.textContent).toContain("OPENED WITH");
      await openEdit(host);
      expect(area().value).toBe("OPENED WITH");
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area(), "NEWLY SAVED TEXT");
        area().dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { host.querySelector("form")!.requestSubmit(); });
      expect(action).toHaveBeenCalledTimes(1);
      expect(host.querySelector('[data-testid="budget-summary"]')?.textContent).toContain("NEWLY SAVED TEXT");
      await openEdit(host);
      expect(area().value).toBe("NEWLY SAVED TEXT");
      await act(async () => root.unmount());
    }
  });
});
describe("r4 (Codex P2): a budget draft is not invisible when the budget read failed", () => {
  it("the unavailable card shows the saved draft's text read-only, with no form to save over", async () => {
    const { ClientBudgetCardUnavailable } = await import("@/components/client-budget-card");
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    const draft = { key: { clientId: C, kind: "budget", target: "current" }, fields: { budget_notes: "DRAFT BUDGET TEXT" }, revision: 2, savedAt: "t", generation: G1 };
    await act(async () => root.render(createElement(ClientBudgetCardUnavailable, { draft: draft as never })));
    expect(host.querySelector('[data-testid="budget-draft-unavailable"]')?.textContent).toContain("DRAFT BUDGET TEXT");
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.querySelector("form")).toBeNull();
    await act(async () => root.unmount());
  });
});
describe("one busy flag: Discard cannot run while Save budget is pending", () => {
  it("Discard draft (and the chips and the notes) are disabled from submit until the answer; a press then sends no discard; an ERROR unlocks", async () => {
    let answer!: (r: unknown) => void;
    const action = vi.fn(() => new Promise<unknown>((r) => (answer = r)));
    const discard = vi.fn(async () => ({ ok: true }));
    const stored = { key, fields: { budget_level: "somewhat_limited", budget_notes: "n" }, revision: 2, savedAt: "t", generation: G1 };
    const { host, root } = await mount(stored, async () => ({ status: "ok", revision: 3, savedAt: "t", generation: G1 }), discard, action);
    expect((btn(host, "Discard draft") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { host.querySelector("form")!.requestSubmit(); });
    expect(action).toHaveBeenCalledTimes(1);
    expect((btn(host, "Discard draft") as HTMLButtonElement).disabled).toBe(true);
    expect((host.querySelector("textarea") as HTMLTextAreaElement).readOnly).toBe(true);
    await act(async () => { btn(host, "Discard draft")?.click(); });
    expect(discard).not.toHaveBeenCalled();
    await act(async () => { answer({ ok: false, error: "x" }); });
    expect((btn(host, "Discard draft") as HTMLButtonElement).disabled).toBe(false);
    await act(async () => root.unmount());
  });
});
describe("Codex P2 (#2242): Cancel puts back the saved budget", () => {
  it("after changing the level and the notes, Cancel shows the saved values in the summary, the hidden level and the reopened editor, and deletes no draft", async () => {
    for (const withDrafts of [true, false]) {
      const discard = vi.fn(async () => ({ ok: true }));
      const host = document.createElement("div");
      document.body.appendChild(host);
      const root = createRoot(host);
      await act(async () =>
        root.render(createElement(ClientBudgetCard, {
          clientId: C, initial: { budgetLevel: "no_stated_limit", budgetNotes: "SAVED NOTES" }, action: (async () => ({ ok: true as const })) as never,
          ...(withDrafts ? { draft: null, draftActions: { scope: "p:s", save: (async () => ({ status: "ok", revision: 1, savedAt: "t", generation: G1 })) as never, discard: discard as never } } : {}),
        })),
      );
      await openEdit(host);
      const area = () => host.querySelector("textarea") as HTMLTextAreaElement;
      await act(async () => { btn(host, "Somewhat limited")?.click(); });
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area(), "UNSAVED TEXT");
        area().dispatchEvent(new Event("input", { bubbles: true }));
      });
      await act(async () => { btn(host, "Cancel")?.click(); });
      const summary = host.querySelector('[data-testid="budget-summary"]')?.textContent ?? "";
      expect(summary).toContain("No stated limit");
      expect(summary).toContain("SAVED NOTES");
      expect(summary).not.toContain("UNSAVED TEXT");
      expect((host.querySelector('input[name="budget_level"]') as HTMLInputElement).value).toBe("no_stated_limit");
      await openEdit(host);
      expect(area().value).toBe("SAVED NOTES");
      expect(btn(host, "No stated limit")?.getAttribute("aria-pressed")).toBe("true");
      expect(discard).not.toHaveBeenCalled();
      await act(async () => root.unmount());
    }
  });
});
