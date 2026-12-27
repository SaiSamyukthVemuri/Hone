// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => "/clients/c1/sessions/s1",
}));
const folder = "@/app/(app)/clients/[id]/sessions/[sessionId]";
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
vi.mock("@/app/(app)/clients/[id]/sessions/[sessionId]/actions", async (orig) => Object.fromEntries(Object.keys(await orig<Record<string, unknown>>()).map((k) => [k, vi.fn(async () => ({ ok: true }))])));
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { ChartingViewContext } from "@/components/charting-view-context";
import { SessionBlocksView } from "@/app/(app)/clients/[id]/sessions/[sessionId]/session-blocks-view";
import * as blockActions from "@/app/(app)/clients/[id]/sessions/[sessionId]/block-actions";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const create = vi.mocked(blockActions.createTreatmentAreaWithEntryAction);
const scrolledTo = vi.fn();
const SAVED = {
  id: "b1", studio_id: "st1", session_id: "s1", sort_order: 1, mode: "thermo", apilus_modality: null, energy_level: null, minutes_performed: 10,
  machine_frequency: null, primary_area: "Chin", side: "left", custom_area_detail: null, probe_key: null, probe_lot_number: null, probe_lot_confirmed: false,
  block_notes: null, machine_profile_id: null, studio_machine_id: null, machine_mode_key: null, numbing_status: null, numbing_notes: null, tolerance_rating: null,
  reaction_type: null, reaction_notes: null, caution_for_next_session: false, caution_note: null, structured_areas: [], electrolysis_entries: [],
  updated_at: "2026-11-06T10:00:00.000Z", deleted_at: null,
};
let root: ReturnType<typeof createRoot> | null = null;
let host: HTMLElement;

const show = (view: "new" | "current", blocks: unknown[], more: object = {}) => act(async () => root!.render(h(ChartingViewContext.Provider, { value: { view, setView: vi.fn(), notice: null } },
  h(SessionBlocksView as never, { sessionId: "s1", clientId: "c1", blocks, orphanEntries: [], ...more } as never))));
async function chart(view: "new" | "current", blocks: unknown[] = [SAVED], more: object = {}) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await show(view, blocks, more);
}
const NEXT = { ...SAVED, id: "b2", sort_order: 2, primary_area: "Upper lip" };
const byId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (el: Element | null | undefined) => act(async () => { (el as HTMLElement).click(); });
// An unfinished chart in New has its block open already. Classic, and a chart whose form was closed, open it from the button.
const openNew = async () => {
  const button = byId("add-settings-block-cta");
  if (button) await press(button);
  expect(host.querySelector("[data-focus-editor]")).not.toBeNull();
};
const chip = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim().replace(/^\+ /, "") === text);
async function type(el: Element | null | undefined, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const field = (label: string) => [...host.querySelectorAll("label")].find((l) => l.textContent?.includes(label))?.querySelector("input");
const notes = () => byId("additional-notes") as HTMLTextAreaElement;

async function chartOneArea() {
  await press(chip("Upper lip"));
  await press(byId("laterality-Upper lip-left") ?? host.querySelector('[data-testid^="laterality-Upper lip-left"]'));
  await press(chip("Thermolysis"));
  await type(field("Thermolysis duration (s)"), "0.733");
  await type(field("Thermolysis intensity %"), "42");
  await type(field("Minutes performed"), "15");
  await press(chip("Mild redness") ?? host.querySelector('[data-testid^="obs-chip-"]'));
  await type(notes(), "Second line kept as typed.");
}

beforeEach(() => {
  scrolledTo.mockReset();
  Element.prototype.scrollIntoView = function (this: Element) { scrolledTo(this.id || this.getAttribute("data-testid")); };
  create.mockReset();
  create.mockResolvedValue({ ok: true } as never);
});
afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  window.history.replaceState(null, "", "/");
});

describe("compact charting: the open block", () => {
  it("is open at once on an unfinished chart, above the saved blocks, and does not move the page", async () => {
    await chart("new");
    const editor = host.querySelector("[data-focus-editor]")!;
    expect(editor.compareDocumentPosition(byId("area-section-b1")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const add = byId("add-settings-block-cta")!;
    expect(byId("area-section-b1")!.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING, "at the end of Recorded treatments").toBeTruthy();
    expect(scrolledTo).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(document.body);
  });

  it("offers no second block while the first one of the visit is open", async () => {
    await chart("new", []);
    expect(host.querySelector("[data-focus-editor]")).not.toBeNull();
    expect(byId("add-settings-block-cta")).toBeNull();
  });

  it("Add settings block brings an untouched open block into view, and never drops one that holds something", async () => {
    await chart("new");
    await press(byId("add-settings-block-cta"));
    expect(host.querySelectorAll("[data-focus-editor]")).toHaveLength(1);
    expect(scrolledTo).toHaveBeenLastCalledWith("new-settings-block");
    expect(document.activeElement?.id).toBe("new-settings-block");
    await type(notes(), "Half a block.");
    await press(byId("add-settings-block-cta"));
    expect(notes().value).toBe("Half a block.");
    expect(host.textContent).toContain("Save or cancel this area before you open another.");
    expect(create).not.toHaveBeenCalled();
  });

  it("opens above the saved blocks and comes into view with the focus on it", async () => {
    await chart("new", [SAVED], { chartFinished: true });
    expect(byId("save-treatment-area")).toBeNull();
    await press(byId("add-settings-block-cta"));
    const editor = host.querySelector("[data-focus-editor]")!;
    expect(editor.compareDocumentPosition(byId("area-section-b1")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scrolledTo).toHaveBeenLastCalledWith("new-settings-block");
    expect(document.activeElement?.id).toBe("new-settings-block");
  });

  it("brings a saved block into view when it is opened for editing", async () => {
    await chart("new");
    await press(byId("edit-area-b1"));
    expect(scrolledTo).toHaveBeenLastCalledWith("new-settings-block");
    expect(document.activeElement?.id).toBe("new-settings-block");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Edit Chin · Left");
    const editor = host.querySelector("[data-focus-editor]")!;
    expect(editor.compareDocumentPosition(byId("area-section-b1")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(byId("area-section-b1")!.textContent).toContain("Chin · Left");
  });

  it("keeps an open correction, with what was typed, when the view changes", async () => {
    await chart("new");
    await press(byId("edit-area-b1"));
    await type(notes(), "Half a correction.");
    await show("current", [SAVED]);
    expect(notes().value).toBe("Half a correction.");
    expect(byId("area-section-b1")!.contains(notes())).toBe(true);
    await show("new", [SAVED]);
    expect(notes().value).toBe("Half a correction.");
    expect(byId("area-section-b1")!.contains(notes())).toBe(false);
  });

  it("shows the block that was just saved, whether its record arrives after the editor closes or before", async () => {
    for (const early of [false, true]) {
      await chart("new");
      await openNew();
      await chartOneArea();
      if (early) await show("new", [SAVED, NEXT]);
      scrolledTo.mockReset();
      await press(byId("save-treatment-area"));
      if (!early) await show("new", [SAVED, NEXT]);
      expect(scrolledTo.mock.calls).toEqual([["area-b2"]]);
      await act(async () => root!.unmount());
      host.remove();
    }
    await chart("new");
  });

  it("does not move the page after Cancel, in Classic, or while the next block is open", async () => {
    await chart("new");
    await openNew();
    scrolledTo.mockReset();
    await press(byId("cancel-treatment-area"));
    expect(scrolledTo).not.toHaveBeenCalled();
    await openNew();
    await chartOneArea();
    scrolledTo.mockReset();
    await press(byId("save-and-add-another"));
    await show("new", [SAVED, NEXT]);
    expect(scrolledTo.mock.calls).toEqual([["new-settings-block"]]);
    await act(async () => root!.unmount());
    host.remove();
    await chart("current");
    await openNew();
    await chartOneArea();
    scrolledTo.mockReset();
    await press(byId("save-treatment-area"));
    await show("current", [SAVED, NEXT]);
    expect(scrolledTo).not.toHaveBeenCalled();
  });

  it("draws a short name for the minutes and keeps the full one for a screen reader", async () => {
    await chart("new");
    await openNew();
    const name = field("Minutes performed (optional)")!.closest("label")!.querySelector("span")!;
    expect(name.textContent).toBe("Minutes performed (optional)");
    expect(name.querySelector(".sr-only")!.textContent).toBe("performed (optional)");
  });

  it("names the thermolysis readings shortly on screen, in full for a screen reader, with EL after the pulses", async () => {
    const order = (names: string[]) => names.map((n) => host.querySelector("[data-focus-editor]")!.textContent!.indexOf(n));
    await chart("new");
    await openNew();
    await press(chip("Thermolysis"));
    const names = ["Thermolysis duration (s)", "Thermolysis intensity %", "Thermolysis pulse count", "Energy level (EL)"];
    expect(order(names).every((at) => at >= 0)).toBe(true);
    expect([...order(names)].sort((a, b) => a - b)).toEqual(order(names));
    const shown = field("Thermolysis duration (s)")!.closest("label")!.querySelector("span")!;
    expect(shown.querySelector(".sr-only")!.textContent).toBe("Thermolysis ");
    await press(chip("Blend"));
    expect(field("Thermolysis duration (s)")!.closest("label")!.querySelector("span")!.querySelector(".sr-only")).toBeNull();
    await act(async () => root!.unmount());
    host.remove();
    await chart("current");
    await openNew();
    await press(chip("Thermolysis"));
    const [level, seconds] = order(["Energy level (EL)", "Thermolysis duration (s)"]);
    expect(level).toBeGreaterThan(-1);
    expect(level).toBeLessThan(seconds);
    expect(field("Thermolysis duration (s)")!.closest("label")!.querySelector("span")!.querySelector(".sr-only")).toBeNull();
  });

  it("leaves the Classic order as it was: saved blocks first", async () => {
    await chart("current");
    await openNew();
    const editor = host.querySelector("[data-focus-editor]")!;
    expect(editor.compareDocumentPosition(byId("area-section-b1")!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    expect(byId("save-and-add-another")).toBeNull();
  });
});

describe("compact charting: the save row", () => {
  it("reads Cancel, Save & add another, Save block", async () => {
    await chart("new");
    await openNew();
    expect([...host.querySelectorAll("[data-save-bar] > button")].map((b) => b.textContent)).toEqual(["Cancel", "Save & add another", "Save block"]);
  });

  it("offers no second block while an already saved one is corrected", async () => {
    await chart("new");
    await press(byId("edit-area-b1"));
    expect([...host.querySelectorAll("[data-save-bar] > button")].map((b) => b.textContent)).toEqual(["Cancel", "Save block"]);
  });

  it("saves once, then opens an empty block for the next area", async () => {
    await chart("new");
    await openNew();
    await chartOneArea();
    await press(byId("save-and-add-another"));
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]![0]).toMatchObject({ minutesPerformed: 15, areas: [expect.objectContaining({ area: "Upper lip" })] });
    expect(notes().value).toBe("");
    expect(chip("Upper lip")!.getAttribute("aria-pressed")).toBe("false");
    expect(host.querySelector("[data-save-message]")!.textContent).toContain("Block saved");
    expect(document.activeElement?.id).toBe("new-settings-block");
  });

  it("stores one treatment when Save and add another is pressed twice", async () => {
    await chart("new");
    await openNew();
    await chartOneArea();
    await press(byId("save-and-add-another"));
    await press(byId("save-and-add-another"));
    await press(byId("save-treatment-area"));
    expect(create).toHaveBeenCalledTimes(1);
    expect(byId("empty-block-message")!.textContent).toBe("The last block is saved. Choose an area for this one first.");
    await chartOneArea();
    expect(byId("empty-block-message")).toBeNull();
    await press(byId("save-treatment-area"));
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("does not store a new block with nothing in it, and still stores one with a note only", async () => {
    await chart("new");
    await openNew();
    await press(byId("save-treatment-area"));
    expect(create).not.toHaveBeenCalled();
    expect(byId("empty-block-message")!.textContent).toBe("Choose an area first. Nothing is recorded in this block yet.");
    await type(notes(), "Test patch only.");
    await press(byId("save-treatment-area"));
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("chooses the plan's area for the first block only", async () => {
    const plan = { defaultPrimaryArea: "Chin" };
    await chart("new", [], plan);
    expect(chip("Chin")!.getAttribute("aria-pressed")).toBe("true");
    await press(byId("save-and-add-another"));
    expect(create).toHaveBeenCalledTimes(1);
    expect(chip("Chin")!.getAttribute("aria-pressed")).toBe("false");
    await press(byId("save-and-add-another"));
    expect(create).toHaveBeenCalledTimes(1);
    await press(byId("cancel-treatment-area"));
    await openNew();
    expect(chip("Chin")!.getAttribute("aria-pressed")).toBe("false");
  });

  it("shows Modality before a mode is chosen, off and with the reason, and never twice", async () => {
    await chart("new", []);
    const waiting = byId("modality-waits") as HTMLSelectElement;
    expect([waiting.disabled, waiting.textContent]).toEqual([true, "Choose a mode first"]);
    await press(chip("Thermolysis"));
    expect(byId("modality-waits")).toBeNull();
    expect((byId("modality-select") as HTMLSelectElement).disabled).toBe(false);
  });

  it("Classic keeps Modality away until a mode is chosen", async () => {
    await chart("current", []);
    await openNew();
    expect(byId("modality-waits")).toBeNull();
  });

  it("names the area it saves", async () => {
    await chart("new");
    await press(byId("edit-area-b1"));
    expect(byId("new-view-hint-save-row")!.textContent).toBe("Left Chin");
    expect(host.querySelector('[data-save-message="short"]')!.textContent).toContain("Saved");
    await press(byId("cancel-treatment-area"));
    await openNew();
    expect(byId("new-view-hint-save-row")!.textContent).toBe("New block");
    await chartOneArea();
    expect(byId("new-view-hint-save-row")!.textContent).toBe("Left Upper lip");
    for (const area of ["Chin", "Jawline"]) await press(chip(area));
    expect(byId("new-view-hint-save-row")!.textContent).toBe("Left Upper lip and 2 more");
  });

  it("gives the next block its own save key", async () => {
    await chart("new");
    await openNew();
    await chartOneArea();
    await press(byId("save-and-add-another"));
    await chartOneArea();
    await press(byId("save-treatment-area"));
    expect(create).toHaveBeenCalledTimes(2);
    expect(create.mock.calls[1]![0].createKey).not.toBe(create.mock.calls[0]![0].createKey);
    expect(byId("save-treatment-area")).toBeNull();
  });

  it("keeps everything typed and says why when the save is refused", async () => {
    create.mockResolvedValue({ ok: false, error: "Choose a side." } as never);
    await chart("new");
    await openNew();
    await chartOneArea();
    await press(byId("save-and-add-another"));
    expect(notes().value).toBe("Second line kept as typed.");
    expect(host.querySelector('[data-save-message] [role="alert"]')!.textContent).toBe("Choose a side.");
    expect(byId("save-treatment-area")).not.toBeNull();
  });

  it("sends the same values as Classic for the same input", async () => {
    const sent: unknown[] = [];
    for (const view of ["current", "new"] as const) {
      await chart(view);
      await openNew();
      await chartOneArea();
      await press(byId("save-treatment-area"));
      const { createKey, ...values } = create.mock.calls.at(-1)![0];
      expect(createKey).toBeTruthy();
      sent.push(values);
      await act(async () => root!.unmount());
      host.remove();
    }
    expect(Object.keys(sent[1] as object)).toEqual(Object.keys(sent[0] as object));
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[1]).toMatchObject({ mode: "thermo", readings: { thermolysisDurationSeconds: 0.733, thermolysisIntensityPercent: 42 } });
  });
});

describe("compact charting: closing a form", () => {
  const dialog = () => document.querySelector('[data-testid="confirm-dialog"]');
  const answer = (text: string) => press([...dialog()!.querySelectorAll("button")].find((b) => b.textContent!.includes(text)));

  it("asks before Cancel throws away what was typed, and keeps it when the answer is no", async () => {
    await chart("new");
    await openNew();
    await chartOneArea();
    await press(byId("cancel-treatment-area"));
    expect(dialog()!.textContent).toContain("Discard this block?");
    await answer("Keep editing");
    expect(notes().value).toBe("Second line kept as typed.");
    await press(byId("cancel-treatment-area"));
    await answer("Discard");
    expect(notes().value, "a second press on the same spot does not discard").toBe("Second line kept as typed.");
    await act(async () => { await new Promise((r) => setTimeout(r, 800)); });
    await answer("Discard");
    expect(byId("save-treatment-area")).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("closes at once when nothing was changed, and as before in Classic", async () => {
    await chart("new");
    await press(byId("edit-area-b1"));
    await press(byId("cancel-treatment-area"));
    expect(dialog()).toBeNull();
    expect(byId("save-treatment-area")).toBeNull();
    await act(async () => root!.unmount());
    host.remove();
    await chart("current");
    await openNew();
    await chartOneArea();
    await press(byId("cancel-treatment-area"));
    expect(dialog()).toBeNull();
    expect(byId("save-treatment-area")).toBeNull();
  });

  const forms = () => host.querySelectorAll("[data-focus-editor]");
  const row = () => host.querySelector("[data-save-message]")!.textContent;

  it("keeps one form open: an unchanged one makes room for the next", async () => {
    await chart("new", [SAVED, NEXT]);
    await openNew();
    await press(byId("edit-area-b1"));
    expect([forms().length, byId("area-section-b1")!.dataset.editing]).toEqual([1, "true"]);
    await press(byId("edit-area-b2"));
    expect([forms().length, byId("area-section-b2")!.dataset.editing]).toEqual([1, "true"]);
    await openNew();
    expect([forms().length, byId("new-view-hint-save-row")!.textContent]).toEqual([1, "New block"]);
  });

  it("keeps a changed form, with every value, and says what to do first", async () => {
    await chart("new", [SAVED, NEXT]);
    await openNew();
    await chartOneArea();
    scrolledTo.mockReset();
    await press(byId("edit-area-b1"));
    expect([forms().length, byId("area-section-b1")!.dataset.editing]).toEqual([1, "false"]);
    expect(row()).toContain("Save or cancel this area before you open another.");
    expect(scrolledTo).toHaveBeenCalledTimes(1);
    expect(notes().value).toBe("Second line kept as typed.");
    await type(notes(), "Typed on.");
    expect(row()).not.toContain("before you open another");
    await press(byId("save-treatment-area"));
    await press(byId("edit-area-b1"));
    await type(notes(), "Correction.");
    await press(byId("edit-area-b2"));
    await openNew();
    expect([forms().length, notes().value]).toEqual([1, "Correction."]);
  });

  it("lets Classic keep two forms open, as before", async () => {
    await chart("current", [SAVED, NEXT]);
    await press(byId("edit-area-b1"));
    await press(byId("edit-area-b2"));
    expect(forms()).toHaveLength(2);
  });
});

describe("the charting stylesheet", () => {
  it("compiles under the framework's strict CSS module mode", async () => {
    const load = createRequire(join(process.cwd(), "package.json"));
    const postcss = load("postcss");
    const localByDefault = load("next/dist/compiled/postcss-modules-local-by-default");
    const run = async (css: string) => (await postcss([localByDefault({ mode: "pure" })]).process(css, { from: undefined })).css as string;
    await expect(run('[data-x="1"] [data-y] { color: red; }')).rejects.toThrow(/not pure/);
    expect(await run(readFileSync(join(process.cwd(), folder.replace("@/", ""), "workspace.module.css"), "utf8"))).toContain("[data-save-bar]");
  });
});
