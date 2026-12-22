import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { machineModelLabel } from "@/lib/machines/display-name";
import type { MachineDb, RecordedReading } from "@/lib/machines/machine-queries";
import { modeFields, type MachineProfile } from "@/lib/machines/profile-contract";
import { readMachineSetups } from "@/lib/machines/profile-machine-setups";
import { latestMachineSetup } from "@/lib/machines/recorded-summary";
import { MACHINE_SETUP_UNAVAILABLE_COPY, machineSetupLine } from "@/lib/sessions/machine-setup-line";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { MachineRecordedSetups } from "@/components/machines/machine-recorded-setups";
import { AreaSummaries } from "@/components/last-session-summary";
import { TreatmentIntelligenceCard } from "@/components/treatment-intelligence-card";
import { LastVisitCard } from "@/components/last-visit-card";
import { buildLastSessionSummary, type ClinicalSummaryBlock } from "@/lib/sessions/clinical-summary";
import { buildTreatmentIntelligence, withMachineSetups } from "@/lib/sessions/treatment-intelligence";

const SENIOR_3G = MACHINE_CATALOGUE.filter((p) => p.profileId === "dectro-apilus:senior-3g")
  .sort((a, b) => b.version - a.version)[0]!;
const XCELL = MACHINE_CATALOGUE.filter((p) => p.profileId === XCELL_PUR_PROFILE_ID)
  .sort((a, b) => b.version - a.version)[0]!;

function readingsFor(profile: MachineProfile, opts: { capture?: string; at?: string; bump?: number } = {}): RecordedReading[] {
  const mode = profile.modes[0]!;
  return modeFields(mode).map(({ field, stageKey }) => ({
    blockId: "blk-native", deviceId: "dev-1", profileId: profile.profileId,
    profileVersion: profile.version, modeKey: mode.key, stageKey, fieldKey: field.key,
    nativeUnit: field.unit, decimals: field.decimals, captureId: opts.capture ?? "cap-1",
    groupKey: "g1", revision: 1, channels: [], recordedAt: opts.at ?? "2026-11-02T10:00:00Z",
    observationSource: field.expectedSource,
    value: { kind: "value", value: 3 + (opts.bump ?? 0) },
  }));
}

function block(overrides: Partial<ClinicalSummaryBlock> = {}): ClinicalSummaryBlock {
  return {
    sort_order: 1, block_name: null, primary_area: "Chin", side: null, custom_area_detail: null,
    mode: null, apilus_modality: null, energy_level: null, minutes_performed: null,
    probe_label: null, tolerance_rating: null, reaction_type: null, reaction_notes: null,
    caution_for_next_session: false, caution_note: null, ...overrides,
  };
}

describe.each([
  ["Apilus 3G", SENIOR_3G, "Apilus Senior 3G"],
  ["xCell", XCELL, "Apilus XCell Pur"],
] as const)("%s machine chart summary", (_name, profile, machineName) => {
  it("names the machine as the session's machine picker does and gives each reading with the session page's label", () => {
    expect(profile, "profile missing from the catalogue").toBeTruthy();
    const readings = readingsFor(profile);
    const setup = latestMachineSetup(readings, MACHINE_CATALOGUE)!;
    expect(setup.machine).toBe(machineName);
    expect(setup.readings.length).toBe(readings.length);
    const sessionHtml = renderToStaticMarkup(
      createElement(MachineRecordedSetups, { readings, catalogue: MACHINE_CATALOGUE }),
    );
    for (const { field } of modeFields(profile.modes[0]!)) {
      const r = setup.readings.find((x) => x.label.endsWith(field.nativeLabel));
      expect(r, `no reading labelled ${field.nativeLabel}`).toBeTruthy();
      expect(sessionHtml).toContain(field.nativeLabel.replace(/&/g, "&amp;"));
    }
  });

  it("replaces the misleading minutes-only line in the last-treatment card", () => {
    const b = block({ id: "blk-native", minutes_performed: 25, mode: null });
    const legacy = buildLastSessionSummary({ blocks: [b], nextSessionNote: null });
    expect(legacy.areas[0]!.settingsLine).toBe("25 min");
    const setup = latestMachineSetup(readingsFor(profile), MACHINE_CATALOGUE)!;
    const s = buildLastSessionSummary({
      blocks: [b], nextSessionNote: null, machineSetups: new Map([["blk-native", setup]]),
    });
    const line = s.areas[0]!.settingsLine!;
    expect(line.startsWith(`${machineModelLabel(profile)} - `)).toBe(true);
    expect(line.endsWith(" - 25 min")).toBe(true);
    const html = renderToStaticMarkup(createElement(AreaSummaries, { summary: s }));
    expect(html).toContain(machineModelLabel(profile));
    expect(html).toContain(setup.readings[0]!.label.replace(/&/g, "&amp;"));
  });
});

describe("old-style charts are unchanged", () => {
  it("keeps the exact legacy settings line with or without a machine map", () => {
    const b = block({ id: "blk-old", mode: "thermo", energy_level: 11 });
    const plain = buildLastSessionSummary({ blocks: [b], nextSessionNote: null });
    const withMap = buildLastSessionSummary({
      blocks: [b], nextSessionNote: null,
      machineSetups: new Map([["other-block", latestMachineSetup(readingsFor(SENIOR_3G), MACHINE_CATALOGUE)!]]),
    });
    expect(plain.areas[0]!.settingsLine).toBe("Thermolysis - EL 11");
    expect(withMap).toEqual(plain);
  });
});

describe("capture history", () => {
  it("shows a group's latest capture intact, never carrying forward a field the re-recording left blank", () => {
    const first = readingsFor(SENIOR_3G, { capture: "cap-1", at: "2026-11-02T10:00:00Z" });
    expect(first.length).toBeGreaterThan(1);
    const second = readingsFor(SENIOR_3G, { capture: "cap-2", at: "2026-11-02T10:20:00Z", bump: 2 })
      .slice(0, 1)
      .map((r) => ({ ...r, revision: 2 }));
    const setup = latestMachineSetup([...first, ...second], MACHINE_CATALOGUE)!;
    expect(setup.readings).toHaveLength(1);
    expect(setup.readings[0]!.value.startsWith("5")).toBe(true);
  });

  it("ignores captures from an earlier machine or mode in the same block", () => {
    const xcell = readingsFor(XCELL, { capture: "cap-x", at: "2026-11-02T09:00:00Z" });
    const g = readingsFor(SENIOR_3G, { capture: "cap-3g", at: "2026-11-02T10:00:00Z" });
    const setup = latestMachineSetup([...xcell, ...g], MACHINE_CATALOGUE)!;
    expect(setup.machine).toBe("Apilus Senior 3G");
    expect(setup.readings).toHaveLength(g.length);
  });

  it("keeps two channel groups apart instead of merging them", () => {
    const g1 = readingsFor(SENIOR_3G).map((r) => ({ ...r, groupKey: "g1", channels: [1, 2] }));
    const g2 = readingsFor(SENIOR_3G, { bump: 4 }).map((r) => ({ ...r, groupKey: "g2", channels: [3] }));
    const setup = latestMachineSetup([...g1, ...g2], MACHINE_CATALOGUE)!;
    expect(setup.readings.length).toBe(g1.length + g2.length);
    expect(setup.readings.filter((r) => r.label.startsWith("Channels 1, 2 · ")).length).toBe(g1.length);
    expect(setup.readings.filter((r) => r.label.startsWith("Channels 3 · ")).length).toBe(g2.length);
  });

  it("returns nothing for a block with no captures", () => {
    expect(latestMachineSetup([], MACHINE_CATALOGUE)).toBeNull();
  });
});

describe("a failed read is said, never shown as nothing recorded", () => {
  it("states the settings could not be read", () => {
    expect(machineSetupLine("unavailable", 25)).toBe(MACHINE_SETUP_UNAVAILABLE_COPY);
    const s = buildLastSessionSummary({
      blocks: [block({ id: "blk-native", minutes_performed: 25 })], nextSessionNote: null,
      machineSetups: new Map([["blk-native", "unavailable" as const]]),
    });
    expect(s.areas[0]!.settingsLine).toBe(MACHINE_SETUP_UNAVAILABLE_COPY);
  });
});

describe("readMachineSetups uses the session page's reader for native blocks only", () => {
  const native = { id: "b-native", session_id: "s1", machine_profile_id: SENIOR_3G.profileId, machine_mode_key: "x" };
  const failing = { id: "b-fail", session_id: "s1", machine_profile_id: SENIOR_3G.profileId, studio_machine_id: "m1" };
  const legacy = { id: "b-legacy", session_id: "s1", machine_profile_id: null };

  it("calls setup_readings_for_block per native block and marks failures unavailable", async () => {
    const rpc = vi.fn(async (_fn: string, args: { p_block_id: string }) =>
      args.p_block_id === "b-fail"
        ? { data: null, error: { code: "42501", message: "denied" }, status: 403 }
        : { data: [], error: null, status: 200 });
    const connect = vi.fn(async () => ({ rpc }) as unknown as MachineDb);
    const out = await readMachineSetups([native, failing, legacy, native], connect);
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(rpc.mock.calls.every(([fn]) => fn === "setup_readings_for_block")).toBe(true);
    expect(out.get("b-fail")).toBe("unavailable");
    expect(out.has("b-native")).toBe(false);
    expect(out.has("b-legacy")).toBe(false);
  });

  it("opens no client when no block is machine-charted", async () => {
    const connect = vi.fn();
    const out = await readMachineSetups([legacy], connect);
    expect(connect).not.toHaveBeenCalled();
    expect(out.size).toBe(0);
  });
});

describe("a saved treatment on the MultiPlex placeholder is summarised without a model", () => {
  const block = { id: "b1", session_id: "s1", machine_profile_id: XCELL_PUR_PROFILE_ID, studio_machine_id: "dev-1" };
  const row = {
    session_block_id: "b1", machine_profile_id: XCELL.profileId, machine_profile_version: XCELL.version, mode_key: XCELL.modes[0]!.key,
    group_key: "g1", channels: [], stage_key: null, field_key: "k", value_numeric: 3, absence_reason: null, native_unit: "", decimals: 0,
    revision: 1, capture_id: "c1", studio_machine_id: "dev-1", observation_source: null, recorded_at: "2026-11-02T10:00:00Z",
  };
  async function machineFor(lookup: { data: unknown; error: { message: string } | null }) {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) q[m] = () => q;
    q.limit = async () => lookup;
    const db = { rpc: async () => ({ data: [row], error: null, status: 200 }), from: () => q } as unknown as MachineDb;
    const setup = (await readMachineSetups([block], async () => db)).get("b1");
    return setup && setup !== "unavailable" ? setup.machine : setup;
  }

  it("names a Pur only when the unit is a registered one", async () => {
    expect(await machineFor({ data: [{ id: "dev-1" }], error: null })).toBe("Apilus XCell");
    expect(await machineFor({ data: [{ id: "other" }], error: null })).toBe("Apilus XCell Pur");
  });

  it("stays generic when it cannot tell", async () => {
    expect(await machineFor({ data: null, error: { message: "denied" } })).toBe("Apilus XCell");
  });
});

describe("Treatment intelligence latest setup", () => {
  const sessions = [{ id: "s1", started_at: "2026-11-02T10:00:00Z", modality: "electrolysis" }];
  const intelBlock = (id: string, extra: Record<string, unknown> = {}) => ({
    id, session_id: "s1", primary_area: "Chin", block_name: null, mode: null, apilus_modality: null,
    energy_level: null, machine_frequency: null, probe_label: "F3", minutes_performed: 25,
    tolerance_rating: null, reaction_type: null, caution_for_next_session: false, caution_note: null,
    entry_hairs: [], ...extra,
  });

  it("shows the machine and readings for a machine-charted latest block", () => {
    const base = buildTreatmentIntelligence({ sessionsNewestFirst: sessions as never, blocks: [intelBlock("b1")] });
    const setup = latestMachineSetup(readingsFor(XCELL), MACHINE_CATALOGUE)!;
    const intel = withMachineSetups(base, new Map([["b1", setup]]));
    const html = renderToStaticMarkup(createElement(TreatmentIntelligenceCard, { intelligence: intel, unavailable: false, timeZone: "UTC" }));
    expect(html).toContain(machineModelLabel(XCELL));
    expect(html).toContain(setup.readings[0]!.label.replace(/&/g, "&amp;"));
  });

  it("keeps the old-style line for an old-style block", () => {
    const base = buildTreatmentIntelligence({
      sessionsNewestFirst: sessions as never,
      blocks: [intelBlock("b2", { mode: "thermo", energy_level: 11 })],
    });
    expect(withMachineSetups(base, new Map())).toBe(base);
    const html = renderToStaticMarkup(createElement(TreatmentIntelligenceCard, { intelligence: base, unavailable: false, timeZone: "UTC" }));
    expect(html).toContain("Thermolysis · EL 11");
  });
});

describe("the Overview last-treatment card shows the machine setup", () => {
  const card = (summary: ReturnType<typeof buildLastSessionSummary>) =>
    renderToStaticMarkup(createElement(LastVisitCard, {
      clientId: "c", sessionId: "s", startedAt: "2026-11-02T10:00:00Z", modality: "electrolysis", performerName: null,
      aftercareExplainedAt: null, totalMinutes: 25, isLatestSession: true, summary, unavailable: false, timeZone: "UTC",
    }));
  const b = block({ id: "blk-native", minutes_performed: 25 });

  it("renders the machine name and each reading for a machine-charted area", () => {
    const setup = latestMachineSetup(readingsFor(XCELL), MACHINE_CATALOGUE)!;
    const html = card(buildLastSessionSummary({ blocks: [b], nextSessionNote: null, machineSetups: new Map([["blk-native", setup]]) }));
    expect(html).toContain("Apilus XCell Pur");
    for (const r of setup.readings) expect(html).toContain(r.label.replace(/&/g, "&amp;"));
  });

  it("says the settings could not be read when the read failed", () => {
    const html = card(buildLastSessionSummary({ blocks: [b], nextSessionNote: null, machineSetups: new Map([["blk-native", "unavailable" as const]]) }));
    expect(html).toContain(MACHINE_SETUP_UNAVAILABLE_COPY.replace(/'/g, "&#x27;"));
  });

  it("keeps the old-style fields for an old-style area", () => {
    const html = card(buildLastSessionSummary({ blocks: [block({ id: "blk-old", mode: "thermo", energy_level: 11 })], nextSessionNote: null }));
    expect(html).toContain("Thermolysis");
    expect(html).toContain("EL 11");
    expect(html).not.toContain("Machine settings");
  });
});
