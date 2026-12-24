// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push, refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", () => ({ addElectrolysisEntryAction: vi.fn() }));
const { createElement } = await import("react");
const { createRoot } = await import("react-dom/client");
const { act } = await import("react");
const { registeredGuardCount } = await import("@/lib/sessions/use-unsaved-guard");
const { NextVisitNoteForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/NextVisitNoteForm");
const { SimplifiedEntryForm } = await import("@/app/(app)/clients/[id]/sessions/[sessionId]/simplified-entry-form");
const { ClinicalNotesSection } = await import("@/components/clinical-notes-section");
const { ClientBudgetCard } = await import("@/components/client-budget-card");
const { ProfileTabBar } = await import("@/components/profile-tab-bar");
const { profileTabsFor } = await import("@/lib/clients/profile-tabs");
const { LogLaserEntryForm } = await import("@/components/log-laser-entry-form");
const { ChartingViewContext } = await import("@/components/charting-view-context");
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BLOCK = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: null, apilus_modality: null, energy_level: null,
  minutes_performed: null, machine_frequency: null, primary_area: "Upper lip", side: "center", custom_area_detail: null,
  probe_key: null, probe_lot_number: null, probe_lot_confirmed: false, block_notes: null, machine_profile_id: null,
  studio_machine_id: null, machine_mode_key: null, updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};

let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  document.querySelectorAll("a[data-away]").forEach((a) => a.remove());
});
async function mount(el: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
}
const type = (el: HTMLTextAreaElement, v: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, v);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
async function clickAwayLink() {
  const a = document.createElement("a");
  a.href = "/calendar";
  a.dataset.away = "1";
  a.textContent = "Calendar";
  document.body.appendChild(a);
  const ev = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  await act(async () => {
    a.dispatchEvent(ev);
  });
  return ev;
}

describe("unsaved charting entries ask before leaving (PERF-02)", () => {
  it("a typed next-visit note arms the leave guard and a nav link opens the Leave prompt", async () => {
    await mount(createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "", action: vi.fn() as never }));
    expect(registeredGuardCount()).toBe(0);
    await type(host!.querySelector("textarea") as HTMLTextAreaElement, "Bring numbing cream next time");
    expect(registeredGuardCount()).toBe(1);
    const ev = await clickAwayLink();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.body.textContent).toMatch(/Leave without saving\?/);
  });

  it("an untouched next-visit note arms nothing", async () => {
    await mount(createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "Saved earlier", action: vi.fn() as never }));
    expect(registeredGuardCount()).toBe(0);
  });

  it("a pass entry with typed notes arms the leave guard and a nav link opens the Leave prompt", async () => {
    await mount(createElement(SimplifiedEntryForm, { block: BLOCK as never, sessionId: "s1", clientId: "c1" }));
    expect(registeredGuardCount()).toBe(0);
    await type(host!.querySelector('[data-testid="additional-notes"]') as HTMLTextAreaElement, "Client flinched at the chin");
    expect(registeredGuardCount()).toBe(1);
    const ev = await clickAwayLink();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.body.textContent).toMatch(/Leave without saving\?/);
  });

  it("a next-visit note refused as stale keeps the guard armed", async () => {
    const action = vi.fn(async () => ({ ok: false as const, code: "stale" as const, error: "This note changed.", latest: "Other text" }));
    await mount(createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "", action: action as never }));
    await type(host!.querySelector("textarea") as HTMLTextAreaElement, "Mine");
    await act(async () => [...host!.querySelectorAll("button")].find((b) => b.textContent === "Save note")!.click());
    expect(action).toHaveBeenCalledTimes(1);
    expect((host!.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Mine");
    expect(registeredGuardCount()).toBe(1);
  });

  describe("a next-visit note typed back to what is saved", () => {
    const note = () => host!.querySelector("textarea") as HTMLTextAreaElement;
    const save = () => act(async () => [...host!.querySelectorAll("button")].find((b) => /Save note|Saving/.test(b.textContent ?? ""))!.click());
    const open = (action: () => Promise<unknown>) =>
      mount(createElement(NextVisitNoteForm, { sessionId: "s1", clientId: "c1", initialNote: "start lower", action: action as never }));

    it("no longer asks, and asks again on the next change", async () => {
      await open(vi.fn());
      await type(note(), "start lowerx");
      expect(registeredGuardCount()).toBe(1);
      await type(note(), "start lower");
      expect(registeredGuardCount()).toBe(0);
      expect(host!.textContent).not.toContain("Unsaved changes");
      await type(note(), "start higher");
      expect(registeredGuardCount()).toBe(1);
      expect(host!.textContent).toContain("Unsaved changes");
    });

    it("compares with the last saved text, not the text the page opened with", async () => {
      await open(vi.fn(async () => ({ ok: true, cleared: false })));
      await type(note(), "start higher");
      await save();
      expect(registeredGuardCount()).toBe(0);
      await type(note(), "start lower");
      expect(registeredGuardCount()).toBe(1);
      await type(note(), "start higher");
      expect(registeredGuardCount()).toBe(0);
    });

    it("keeps asking when an earlier save got no answer, because the chart may hold that text", async () => {
      await open(vi.fn(async () => { throw new TypeError("Failed to fetch"); }));
      await type(note(), "start higher");
      await save();
      await type(note(), "start lower");
      expect(registeredGuardCount()).toBe(1);
    });

    it("keeps asking when it is typed back while the other text is being saved", async () => {
      let answer!: (r: unknown) => void;
      await open(vi.fn(() => new Promise((r) => { answer = r; })));
      await type(note(), "start higher");
      await save();
      await type(note(), "start lower");
      expect(registeredGuardCount()).toBe(1);
      await act(async () => answer({ ok: true, cleared: false }));
      expect(registeredGuardCount()).toBe(1);
      expect(host!.textContent).toContain("Unsaved changes");
    });
  });
});

const SECTIONS = [{ kind: "consultation", label: "Consultation", description: "d", placeholder: "p", notes: [], total: 0 }];
const chartNotes = (extra: object = {}) =>
  createElement(ClinicalNotesSection, { clientId: "c1", variant: "compact", sections: SECTIONS as never, addAction: vi.fn() as never, reviseAction: vi.fn() as never, ...extra });

describe.each(["new", "current"] as const)("the chart's other entries ask before leaving in the %s view", (view) => {
  const inView = (el: ReturnType<typeof createElement>) =>
    createElement(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } }, el);

  it("a typed consultation note asks, even after its panel is closed", async () => {
    await mount(inView(createElement("details", { open: true }, createElement("summary", null, "Consultation"), chartNotes())));
    await act(async () => [...host!.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add note")!.click());
    expect(registeredGuardCount()).toBe(0);
    await type(host!.querySelector("textarea") as HTMLTextAreaElement, "Coarse regrowth at the chin");
    expect(registeredGuardCount()).toBe(1);
    host!.querySelector("details")!.open = false;
    const ev = await clickAwayLink();
    expect(ev.defaultPrevented).toBe(true);
    const dialog = document.querySelector('[data-testid="confirm-dialog"]')!;
    expect(dialog.textContent).toMatch(/Leave without saving\?/);
    expect(dialog.closest("details")).toBeNull();
  });

  it("a laser entry that was not added asks", async () => {
    await mount(inView(createElement(LogLaserEntryForm, { sessionId: "s1", clientId: "c1", lastEntry: null, treatmentCounts: {}, action: vi.fn() as never })));
    expect(registeredGuardCount()).toBe(0);
    await type(host!.querySelector("textarea") as HTMLTextAreaElement, "Mild erythema");
    expect(registeredGuardCount()).toBe(1);
    const ev = await clickAwayLink();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.body.textContent).toMatch(/Leave without saving\?/);
  });
});

describe("a note whose draft autosaves", () => {
  it("does not ask, because its draft is kept", async () => {
    const draftActions = { scope: "p:st", save: vi.fn(async () => ({ status: "ok", revision: 1, savedAt: "t" })), discard: vi.fn(async () => ({ ok: true })) };
    await mount(chartNotes({ drafts: [], draftActions }));
    await act(async () => [...host!.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Add note")!.click());
    await type(host!.querySelector("textarea") as HTMLTextAreaElement, "Kept as a draft");
    expect(registeredGuardCount()).toBe(0);
  });
});

describe("the profile's budget notes ask before leaving", () => {
  const button = (name: string) => [...host!.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name)!;
  const press = (name: string) => act(async () => button(name).click());
  const open = async (extra: object = {}) => {
    await mount(createElement(ClientBudgetCard, {
      clientId: "c1", initial: { budgetLevel: null, budgetNotes: "Saved earlier" }, action: vi.fn(async () => ({ ok: true as const })), ...extra,
    }));
    await press("Edit budget");
  };
  const notes = () => host!.querySelector("textarea") as HTMLTextAreaElement;

  it("typed notes open the Leave prompt on a nav link; opening the editor alone does not", async () => {
    await open();
    expect(registeredGuardCount()).toBe(0);
    await type(notes(), "Prefers short visits");
    expect(registeredGuardCount()).toBe(1);
    const ev = await clickAwayLink();
    expect(ev.defaultPrevented).toBe(true);
    expect(document.body.textContent).toMatch(/Leave without saving\?/);
    await press("Cancel");
    expect(registeredGuardCount()).toBe(0);
  });

  it("a budget level alone asks, and a confirmed save stops asking", async () => {
    await open();
    await press("Somewhat limited");
    expect(registeredGuardCount()).toBe(1);
    await act(async () => host!.querySelector("form")!.requestSubmit());
    expect(host!.textContent).toContain("Saved.");
    expect(registeredGuardCount()).toBe(0);
  });

  it("a refused save keeps asking", async () => {
    await open({ action: vi.fn(async () => ({ ok: false as const, error: "Could not save." })) });
    await type(notes(), "Prefers short visits");
    await act(async () => host!.querySelector("form")!.requestSubmit());
    expect(host!.textContent).toContain("Could not save.");
    expect(registeredGuardCount()).toBe(1);
  });

  it("does not ask when the draft autosaves", async () => {
    const draftActions = { scope: "p:st", save: vi.fn(async () => ({ status: "ok", revision: 1, savedAt: "t" })), discard: vi.fn(async () => ({ ok: true })) };
    await open({ draftActions });
    await type(notes(), "Kept as a draft");
    expect(registeredGuardCount()).toBe(0);
  });
});

describe("switching client profile sections with unsaved notes", () => {
  const profile = (notes: ReturnType<typeof createElement>) =>
    createElement("div", null, createElement(ProfileTabBar, { active: "notes", tabs: profileTabsFor({ isOwner: true }) }), notes);
  const budget = () =>
    createElement(ClientBudgetCard, { clientId: "c1", initial: { budgetLevel: null, budgetNotes: "" }, action: vi.fn() as never });
  const click = (name: string) =>
    act(async () => [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name)!.click());

  it.each([["budget notes", budget, "Edit budget"], ["a consultation note", chartNotes, "Add note"]] as const)("%s: a section tab waits for Leave, and Stay keeps the text", async (_, notes, edit) => {
    push.mockClear();
    await mount(profile(notes()));
    await click(edit);
    await type(host!.querySelector("textarea") as HTMLTextAreaElement, "Typed and not saved");
    await click("Photos");
    expect(push).not.toHaveBeenCalled();
    await click("Stay");
    expect((host!.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Typed and not saved");
    expect(push).not.toHaveBeenCalled();
    await click("Photos");
    await click("Leave");
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][0]).toContain("tab=photos");
  });

  it("nothing typed switches at once", async () => {
    push.mockClear();
    await mount(profile(budget()));
    await click("Photos");
    expect(push).toHaveBeenCalledTimes(1);
  });
});
