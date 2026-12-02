import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ChartingViewContext } from "@/components/charting-view-context";
import { SettingDraftFields } from "@/components/machines/setting-draft-fields";
import { nativeFieldGroups, priorSetupView } from "@/lib/machines/charting";
import { modeFields } from "@/lib/machines/profile-contract";
import { assembleReadings, draftKey, firstGroup } from "@/lib/machines/setting-groups";
import { XCELL_PUR_PROFILES, XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";

// HON-8 (Chloe, 27 Nov): new MultiPlex charting no longer offers or writes UL, and the long blurbs under EL and UL are gone. EL stays.
// A reading a visit recorded BEFORE this keeps showing exactly as recorded: the contract itself is untouched, so history, the last-visit
// summary and exports (which read the stored rows and the contract) are unchanged. Only the ENTRY projection and the submit path change.

const runtimeCatalogue = vi.hoisted(() => ({ value: [] as MachineProfile[] }));
vi.mock("@/lib/machines/synthetic-profile", () => ({ catalogueForRuntime: () => runtimeCatalogue.value }));
const { validateSubmittedReadings } = await import("@/lib/machines/validate-submitted-readings");

const xcell = XCELL_PUR_PROFILES[0]!;
const multiplex = xcell.modes.find((m) => m.key === "multiplex")!;
const entryKeys = () => nativeFieldGroups(xcell, multiplex).flatMap((g) => g.fields.map((f) => f.key));
const html = () =>
  renderToStaticMarkup(
    createElement(
      ChartingViewContext.Provider,
      { value: { view: "new", setView: () => undefined, notice: null } },
      createElement(SettingDraftFields, { profile: xcell, mode: multiplex, groups: firstGroup(), groupOrdinal: 1, editDraft: () => {}, onAdvanceOrdinal: () => {}, setValue: () => {}, flipChannel: () => {} }),
    ),
  );

describe("new MultiPlex entry offers EL and not UL, with no blurb under either", () => {
  it("control: the contract still declares both fields (history needs UL's label and unit)", () => {
    const contract = modeFields(multiplex).map(({ field }) => field.key);
    expect(contract).toContain("displayed_el");
    expect(contract).toContain("displayed_ul");
  });
  it("the entry projection keeps EL and every other MultiPlex field, and drops only UL", () => {
    const keys = entryKeys();
    expect(keys).toContain("displayed_el");
    expect(keys).not.toContain("displayed_ul");
    const contract = modeFields(multiplex).map(({ field }) => field.key).filter((k) => k !== "displayed_ul");
    expect([...keys].sort()).toEqual([...contract].sort());
  });
  it("EL carries no advisory text", () => {
    const el = nativeFieldGroups(xcell, multiplex).flatMap((g) => g.fields).find((f) => f.key === "displayed_el")!;
    expect(el.advisory).toEqual([]);
  });
  it("the rendered form has an EL input, no UL input or label, and none of the two blurbs", () => {
    const h = html();
    expect(h).toContain('data-testid="reading-displayed_el"');
    expect(h).not.toContain("displayed_ul");
    expect(h).not.toContain("Hone never calculates");
    expect(h).not.toContain("Recorded as text exactly as displayed");
    expect(h).not.toContain("Dectro&#x27;s chart");
  });
  it("other fields keep their own notes (only EL and UL are quieted)", () => {
    const withNote = nativeFieldGroups(xcell, multiplex).flatMap((g) => g.fields).filter((f) => f.key !== "displayed_el" && f.advisory.length > 0);
    expect(withNote.length).toBeGreaterThan(0);
  });
  it("a stale UL value in a restored draft is never submitted", () => {
    const groups = nativeFieldGroups(xcell, multiplex);
    const draft: Record<string, string> = {};
    for (const g of groups) for (const f of g.fields) draft[draftKey(g.key, f)] = f.key === "displayed_el" ? "12" : "";
    draft["_mode::::displayed_ul"] = "9";
    const sent = assembleReadings(groups, draft).map((r) => r.fieldKey);
    expect(sent).toEqual(["displayed_el"]);
  });
});

describe("the server refuses a new UL reading and still accepts EL", () => {
  const device = { deviceId: "d1", profileId: XCELL_PUR_PROFILE_ID, profileVersion: xcell.version, installedOptions: [] } as unknown as StudioDevice;
  const text = (v: string) => ({ kind: "text" as const, value: v });
  it("UL is refused", () => {
    runtimeCatalogue.value = [...MACHINE_CATALOGUE];
    const out = validateSubmittedReadings(device, xcell, "multiplex", [{ stageKey: null, fieldKey: "displayed_ul", value: text("--"), observationSource: "machine-displayed" }], []);
    expect("error" in out).toBe(true);
  });
  it("EL is accepted", () => {
    runtimeCatalogue.value = [...MACHINE_CATALOGUE];
    const out = validateSubmittedReadings(device, xcell, "multiplex", [{ stageKey: null, fieldKey: "displayed_el", value: { kind: "value", value: 12 }, observationSource: "machine-displayed" }], []);
    expect("rows" in out).toBe(true);
  });
});

describe("a visit that recorded UL still shows it exactly as recorded", () => {
  it("the next-visit / last-visit view labels and prints the recorded UL and EL", () => {
    const view = priorSetupView({
      deviceId: "d1",
      profileId: XCELL_PUR_PROFILE_ID,
      profileVersion: xcell.version,
      modeKey: "multiplex",
      recordedAt: "2026-11-20T10:00:00Z",
      sessionId: "s1",
      groups: [{ groupId: "g1", channels: [], readings: { displayed_el: { kind: "value", value: 717 }, displayed_ul: { kind: "text", value: "--" } } }],
    } as never);
    if ("unavailable" in view) throw new Error(view.unavailable);
    const rows = view.groups[0]!.rows;
    expect(rows.find((r) => r.key === "displayed_ul")).toMatchObject({ label: "UL", display: "--" });
    expect(rows.find((r) => r.key === "displayed_el")).toMatchObject({ label: "EL" });
  });
});
