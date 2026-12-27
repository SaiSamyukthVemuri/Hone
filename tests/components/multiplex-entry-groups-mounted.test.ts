// @vitest-environment jsdom
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChartingViewContext } from "@/components/charting-view-context";
import { MachineReadingEntry } from "@/components/machines/machine-reading-entry";
import { MachineRecordedSetups } from "@/components/machines/machine-recorded-setups";
import { MachineSettingDraft } from "@/components/machines/machine-setting-draft";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { nativeFieldGroups } from "@/lib/machines/charting";
import type { RecordedReading } from "@/lib/machines/machine-queries";
import { MULTIPLEX_ENTRY_ROWS } from "@/lib/machines/multiplex-entry";
import { modeFields, type ReadingValue } from "@/lib/machines/profile-contract";
import { latestMachineSetup } from "@/lib/machines/recorded-summary";
import { copyCurrentSettingGroups, type GroupSubmission } from "@/lib/machines/setting-groups";
import { XCELL_PUR_PROFILE_ID, XCELL_PUR_PROFILES } from "@/lib/machines/xcell-pur";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const profile = XCELL_PUR_PROFILES[0]!;
const mode = profile.modes.find((m) => m.key === "multiplex")!;
const scope = { deviceId: "dev-1", profileId: XCELL_PUR_PROFILE_ID, profileVersion: profile.version, modeKey: "multiplex" };
const num = (value: number): ReadingValue => ({ kind: "value", value });
const OLD: Record<string, ReadingValue> = {
  displayed_el: num(42), displayed_ul: { kind: "text", value: " 07.50 " },
  slow_thermolysis_duration: num(1.8), slow_thermolysis_intensity: num(20),
  snap_duration: num(0.045), snap_intensity: num(57), snap_count: num(2), snap_interval: num(0.5),
};
function capture(values: Record<string, ReadingValue>, revision: number): RecordedReading[] {
  return modeFields(mode).filter(({ field }) => field.key in values).map(({ field, stageKey }) => ({
    ...scope, blockId: "blk", stageKey, fieldKey: field.key, nativeUnit: field.unit, decimals: field.decimals,
    captureId: `cap-${revision}`, groupKey: "g1", revision, channels: [], recordedAt: `2026-11-02T10:0${revision}:00Z`,
    observationSource: field.expectedSource, value: values[field.key]!,
  }));
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
async function mount(el: ReactElement) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(el));
}
const input = (key: string) => host!.querySelector<HTMLInputElement>(`[data-testid="reading-${key}"]`);
async function type(key: string, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(key), value);
    input(key)!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
function named(name: string): Element {
  const hit = [...host!.querySelectorAll('[role="group"]')].find((g) => {
    const id = g.getAttribute("aria-labelledby");
    return id !== null && host!.querySelector(`[id="${id}"]`)?.textContent === name;
  });
  if (!hit) throw new Error(`no group named ${name}`);
  return hit;
}
const keysIn = (g: Element) => [...g.querySelectorAll("input")].map((i) => i.dataset.testid);

function expectGroupedEntry() {
  expect(keysIn(named("Slow thermolysis"))).toEqual(["reading-slow_thermolysis_duration", "reading-slow_thermolysis_intensity"]);
  expect(keysIn(named("Flash thermolysis"))).toEqual(["reading-snap_duration", "reading-snap_intensity", "reading-snap_count", "reading-snap_interval"]);
  expect(named("Slow thermolysis").parentElement).toBe(named("Flash thermolysis").parentElement);
  expect(host!.querySelector('[data-testid="field-unit-snap_interval"]')?.textContent).toBe("(s)");
  expect(host!.querySelector('[data-testid="field-unit-snap_intensity"]')?.textContent).toBe("(%)");
  expect(input("displayed_el")).toBeTruthy();
  expect(input("displayed_ul")).toBeNull();
}

describe("MultiPlex entry groups Slow and Flash, keeps EL and has no UL", () => {
  it("a new area", async () => {
    await mount(createElement(MachineSettingDraft, { profile, mode, onDraftChange: () => {} }));
    expectGroupedEntry();
    expect(host!.textContent).not.toContain("text label");
  });

  it("a copied or reused old area takes every other value exactly and leaves its UL on the source", async () => {
    const source = capture(OLD, 1);
    const before = structuredClone(source);
    const groups = copyCurrentSettingGroups(source, scope, nativeFieldGroups(profile, mode));
    let sent: { groups: GroupSubmission[]; blocking: string | null } | null = null;
    await mount(createElement(MachineSettingDraft, {
      profile, mode, restore: { groups, groupOrdinal: 1, confirmed: [] }, onDraftChange: (d) => { sent = d; },
    }));
    expectGroupedEntry();
    expect(input("displayed_el")!.value).toBe("42");
    expect(input("snap_duration")!.value).toBe("0.045");
    expect(sent!.blocking).toBeNull();
    const values = Object.fromEntries(sent!.groups[0]!.readings.map((r) => [r.fieldKey, r.value]));
    const { displayed_ul: _ul, ...rest } = OLD;
    expect(values).toEqual(rest);
    expect(source).toEqual(before);
  });

  it("a saved area with UL can be corrected without UL, and the save sends none", async () => {
    const onRecord = vi.fn(async (_input: { groups: GroupSubmission[] }) => ({ ok: true, captures: 1 }));
    await mount(createElement(MachineReadingEntry, {
      profile, mode, blockId: "blk", deviceId: "dev-1", recordedGroups: capture(OLD, 1), onRecord, mintKey: () => "k",
    }));
    expectGroupedEntry();
    for (const [k, v] of [["slow_thermolysis_duration", "1.90"], ["slow_thermolysis_intensity", "21"], ["snap_duration", "0.050"], ["snap_intensity", "60"], ["snap_count", "1"]] as const) await type(k, v);
    await act(async () => host!.querySelector<HTMLButtonElement>('[data-testid="machine-reading-save"]')!.click());
    expect(onRecord).toHaveBeenCalledTimes(1);
    expect(onRecord.mock.calls[0]![0].groups[0]!.readings.map((r) => r.fieldKey)).not.toContain("displayed_ul");
  });
});

describe("the New view lays MultiPlex out in the two rows the practitioner reads", () => {
  const inNewView = (el: ReactElement) => createElement(ChartingViewContext.Provider, { value: { view: "new", setView: () => undefined, notice: null } }, el);
  const wanted = MULTIPLEX_ENTRY_ROWS.flat();
  const shown = () => [...host!.querySelectorAll<HTMLLabelElement>("[data-entry-grid] label")];

  for (const [name, el] of [
    ["a new area", createElement(MachineSettingDraft, { profile, mode, onDraftChange: () => {} })],
    ["a saved area", createElement(MachineReadingEntry, { profile, mode, blockId: "blk", deviceId: "dev-1", recordedGroups: capture(OLD, 1), onRecord: async () => ({ ok: true, captures: 1 }), mintKey: () => "k" })],
  ] as const) {
    it(`${name}: every label is short, in the asked order, with its unit and without UL`, async () => {
      await mount(inNewView(el));
      expect(wanted.map((f) => f.label)).toEqual(["Slow time (s)", "Slow intensity (%)", "Flash time (s)", "Flash intensity (%)", "Pulses", "Pulse interval (s)", "Energy level (EL)"]);
      expect(shown().map((l) => l.querySelector("[data-short-label]")?.textContent)).toEqual(wanted.map((f) => f.label));
      expect(shown().map((l) => l.querySelector("input")?.dataset.testid)).toEqual(wanted.map((f) => `reading-${f.key}`));
      expect(input("displayed_ul")).toBeNull();
    });
  }

  it("a saved area says that its empty fields are for a change, until something is typed", async () => {
    const saved = { profile, mode, blockId: "blk", deviceId: "dev-1", onRecord: async () => ({ ok: true, captures: 1 }), mintKey: () => "k" };
    const hint = "Saved values are above. Fill in the fields only to record a change.";
    await mount(inNewView(createElement(MachineReadingEntry, { ...saved, recordedGroups: capture(OLD, 1) })));
    expect(host!.textContent).toContain(hint);
    await type("snap_count", "1");
    expect(host!.textContent).not.toContain(hint);
    await act(async () => root!.unmount());
    host!.remove();
    await mount(inNewView(createElement(MachineReadingEntry, { ...saved, recordedGroups: [] })));
    expect(host!.textContent).not.toContain(hint);
  });

  it("the two fields that may stay empty say so inside the empty field, and to a screen reader", async () => {
    await mount(inNewView(createElement(MachineSettingDraft, { profile, mode, onDraftChange: () => {} })));
    const optional = modeFields(mode).filter(({ field }) => field.optional && field.key !== "displayed_ul").map(({ field }) => field.key);
    expect(optional).toEqual(expect.arrayContaining(["snap_interval", "displayed_el"]));
    for (const { key } of wanted) {
      expect(input(key)!.placeholder, key).toBe(optional.includes(key) ? "Optional" : "");
      expect(input(key)!.closest("label")!.textContent!.includes("optional"), key).toBe(optional.includes(key));
    }
  });

  it("the Slow and Flash groups keep their names for a screen reader", async () => {
    await mount(inNewView(createElement(MachineSettingDraft, { profile, mode, onDraftChange: () => {} })));
    expect(keysIn(named("Slow thermolysis"))).toEqual(["reading-slow_thermolysis_duration", "reading-slow_thermolysis_intensity"]);
    expect(keysIn(named("Flash thermolysis"))).toEqual(["reading-snap_duration", "reading-snap_intensity", "reading-snap_count", "reading-snap_interval"]);
  });

  it("another machine and mode keep their own labels", async () => {
    const other = MACHINE_CATALOGUE.find((p) => p.profileId === "dectro-apilus:senior-3g")!;
    await mount(inNewView(createElement(MachineSettingDraft, { profile: other, mode: other.modes[0]!, onDraftChange: () => {} })));
    expect(host!.querySelector("[data-entry-grid]")).toBeNull();
    expect(host!.querySelector("[data-short-label]")).toBeNull();
  });
});

describe("the UL of an old area survives a later correction", () => {
  const corrected = { ...OLD, displayed_el: num(44) };
  delete (corrected as Record<string, unknown>).displayed_ul;
  const both = [...capture(OLD, 1), ...capture(corrected, 2)];
  const ul = (readings: RecordedReading[]) => latestMachineSetup(readings, MACHINE_CATALOGUE)!.readings.filter((r) => /\bUL\b/.test(r.label));

  it("the last-visit summary keeps the exact text and says it is an earlier reading", () => {
    expect(ul(capture(OLD, 1))).toEqual([{ label: "UL", value: " 07.50 " }]);
    expect(ul(both)).toEqual([{ label: "UL (earlier reading)", value: " 07.50 " }]);
    const el = latestMachineSetup(both, MACHINE_CATALOGUE)!.readings.filter((r) => r.label === "EL");
    expect(el).toEqual([{ label: "EL", value: "44" }]);
  });

  it("an area that never had UL gets none", () => {
    expect(ul([...capture(corrected, 1), ...capture(corrected, 2)])).toEqual([]);
  });

  it("UL from another machine is not carried", () => {
    const other = capture(OLD, 1).map((r) => ({ ...r, deviceId: "dev-2" }));
    expect(ul([...other, ...capture(corrected, 2)])).toEqual([]);
  });

  it("the chart still lists the old capture with its UL", async () => {
    await mount(createElement(MachineRecordedSetups, { readings: both, catalogue: MACHINE_CATALOGUE }));
    const old = host!.querySelector('[data-testid="recorded-capture-g1-1"]')!;
    expect(old.textContent).toContain("UL  07.50 ");
    expect(host!.querySelector('[data-testid="recorded-capture-g1-2"]')!.textContent).not.toContain("UL");
  });
});

describe("other machines in the New view", () => {
  const senior = MACHINE_CATALOGUE.filter((p) => p.profileId === "dectro-apilus:senior-3g").sort((a, b) => b.version - a.version)[0]!;
  const seniorMode = (key: string) => senior.modes.find((m) => m.key === key)!;
  const draft = (key: string, view: "new" | "current") => createElement(ChartingViewContext.Provider, { value: { view, setView: () => undefined, notice: null } }, createElement(MachineSettingDraft, { profile: senior, mode: seniorMode(key), onDraftChange: () => {} }));
  const heading = (name: string) => [...host!.querySelectorAll('[role="group"]')].map((g) => host!.querySelector(`[id="${g.getAttribute("aria-labelledby")}"]`)!).find((h) => h.textContent === name)!;

  it("one set of readings is one line, with the notes of its fields, and the mode is not written twice", async () => {
    await mount(draft("microflash", "new"));
    expect(host!.querySelector("[data-entry-line]")).toBeTruthy();
    expect(heading("MicroFlash").closest(".sr-only")).toBeTruthy();
    expect(keysIn(named("MicroFlash"))).toEqual(modeFields(seniorMode("microflash")).map(({ field }) => `reading-${field.key}`));
    const program = input("program_identifier")!;
    expect(host!.querySelector(`[id="${program.getAttribute("aria-describedby")}"]`)?.textContent).toMatch(/leading zeroes/);
  });

  it("two stages keep their boxes and their names, since both can have a time and an intensity", async () => {
    await mount(draft("multiplex", "new"));
    expect(host!.querySelector("[data-entry-line], [data-entry-grid]")).toBeNull();
    const stages = [...new Set(modeFields(seniorMode("multiplex")).map(({ stageKey }) => stageKey).filter(Boolean))].map((k) => seniorMode("multiplex").stages.find((s) => s.key === k)!.nativeLabel);
    expect(stages.length).toBeGreaterThan(1);
    for (const name of stages) expect(heading(name).closest(".sr-only"), name).toBeNull();
  });

  it("Classic keeps the heading and its own grid", async () => {
    await mount(draft("microflash", "current"));
    expect(host!.querySelector("[data-entry-line]")).toBeNull();
    expect(heading("MicroFlash").closest(".sr-only")).toBeNull();
  });
});
