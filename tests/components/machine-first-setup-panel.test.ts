import { describe, expect, it } from "vitest";
import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import { OWNER_INPUT_REQUEST } from "@/lib/machines/owner-input-copy";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";
const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MachineFirstSetupPanel, withheld } = await import(
  "@/components/machines/machine-first-setup-panel"
);
const { MachineFirstSetupConnected } = await import(
  "@/components/machines/machine-first-setup-connected"
);
const { NO_PERSISTENCE, DATABASE_PERSISTENCE, TEST_STORE_PERSISTENCE } =
  await import("@/lib/machines/selection-store");
const { readFileSync } = await import("node:fs");
const nodePath = (await import("node:path")).default;
type Field = MachineProfile["modes"][number]["fields"][number];
const ENTERED: Pick<Field, "optional" | "expectedSource" | "editable" | "verification" | "evidence"> = {
  optional: false,
  expectedSource: "practitioner-entered",
  editable: true,
  verification: "device-confirmed",
  evidence: ["p"],
};
const SYNTHETIC: MachineProfile = {
  profileId: "fixture:panel",
  version: 1,
  family: "Permanence/GEMM-16",
  manufacturer: "Fixture",
  model: "Panel",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [
    {
      id: "p",
      kind: "studio-device-photo",
      consultedOn: "2026-10-12",
      establishes: "A synthetic unit used to render the chosen state.",
    },
  ],
  openQuestions: [],
  channels: {
    count: 16,
    nativeLabel: "Channel",
    associationRequired: false,
    supportsDistinctSettingGroups: true,
    verification: "device-confirmed",
    evidence: ["p"],
  },
  modes: [
    {
      key: "galvanic",
      nativeLabel: "Galvanic",
      family: "galvanic",
      availability: "active",
      verification: "device-confirmed",
      evidence: ["p"],
      stages: [],
      fields: [
        {
          ...ENTERED,
          key: "current",
          nativeLabel: "Current",
          quantity: "current",
          unit: "µA",
          decimals: 0,
          ranges: [
            {
              max: 400,
              class: "hardware-enforced",
              evidence: "p",
              discrepancy: "the brochure and the manual disagree",
            },
          ],
        },
        {
          ...ENTERED,
          key: "duration",
          nativeLabel: "Time",
          quantity: "duration",
          unit: "s",
          decimals: 1,
        },
        {
          ...ENTERED,
          key: "computed",
          nativeLabel: "Total",
          quantity: "energy-display",
          unit: "device-display",
          decimals: 0,
          optional: true,
          expectedSource: "device-computed",
          editable: false,
        },
      ],
    },
  ],
};
const CAT = [SYNTHETIC, ...MACHINE_CATALOGUE];
const SCOPE = { studioId: "studio-synthetic", practitionerId: "pract-synthetic" };
const DEVICE: StudioDevice = {
  deviceId: "room-9",
  studioId: "studio-synthetic",
  profileId: "fixture:panel",
  profileVersion: 1,
  displayName: "Room 9 unit",
  installedOptions: [],
  retiredAt: null,
};
const BASE = { scope: SCOPE, devices: [DEVICE], catalogue: CAT };
const CHOSEN = { ...BASE, initialDeviceId: DEVICE.deviceId };
const ENTRY = { ...CHOSEN, blockId: "block-1", onRecord: async () => ({ ok: true }) };
const UNIT_NAMES = { [DEVICE.deviceId]: "Room 9 unit" };
const prior = (over: Record<string, unknown> = {}) => ({
  blockId: "b1",
  profileId: "fixture:panel",
  profileVersion: 1,
  modeKey: "galvanic",
  groupKey: "g1",
  channels: [],
  stageKey: null,
  fieldKey: "current",
  value: { kind: "value", value: 120 },
  nativeUnit: "µA",
  decimals: 0,
  recordedAt: "2026-09-20T15:04:00Z",
  ...over,
});
function render(props: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(MachineFirstSetupPanel, props));
}
const stripComments = (text: string): string =>
  text
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");
const source = (file: string) => readFileSync(nodePath.resolve(__dirname, "../..", file), "utf8");
const ACTIONS = source("app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts");
const withMode = (profileId: string, mode: Partial<MachineProfile["modes"][number]>): MachineProfile => ({
  ...SYNTHETIC,
  profileId,
  modes: [SYNTHETIC.modes[0]!, { ...SYNTHETIC.modes[0]!, ...mode }],
});
const from = (html: string, testid: string) => html.slice(html.indexOf(`data-testid="${testid}"`));
const tagOf = (html: string, tag: string, testid: string) =>
  (html.match(new RegExp(`<${tag}[^>]*>`, "g")) ?? []).find((t) => t.includes(`data-testid="${testid}"`));
const expectAll = (html: string, present: string[], absent: string[] = []) => {
  for (const text of present) expect(html, text).toContain(text);
  for (const text of absent) expect(html, text).not.toContain(text);
};
describe("the panel with no identity yet", () => {
  const html = render();
  it("heads the block with the machine, says no verified machine is available and why, and offers none", () => {
    expectAll(html, [
      'data-testid="machine-first-panel"',
      "Machine",
      "No verified machine is available to select yet",
      "does not yet know which practitioner and studio is charting",
    ], ["Choose the machine you are working on"]);
  });
  it("states the real persistence status and never claims a saved selection", () => {
    expectAll(html, [
      'data-testid="machine-first-status"',
      "Remembered:",
      "lasts for this form only",
      "Readings from this panel:",
      "none yet",
      "remain the record",
    ], ["Machine and mode:"]);
    expect(html.toLowerCase()).not.toContain("saved");
    expect(html.toLowerCase()).not.toContain("remembered for next time");
  });
  it("renders no dropdown at all without identity, rather than an empty one", () => {
    expect(render({ devices: [DEVICE], catalogue: CAT })).not.toContain('data-testid="machine-select"');
  });
});
describe("the withheld-model catalogue is NOT in the treatment form", () => {
  const html = render({ scope: SCOPE, devices: [], catalogue: MACHINE_CATALOGUE });
  it("names no withheld model, carries no evidence reason or status, and says concisely that nothing is available", () => {
    expectAll(html, ['data-testid="machine-select"'], [
      "Dectro",
      "Silhouet-Tone",
      "Permanence",
      "Not yet selectable",
      "firmware",
      "operating-screen",
      "403",
      "historical records only",
    ]);
    expect(html).toMatch(/no verified machine|not available|no machine/i);
  });
  it("keeps the detail available to a readiness surface", () => {
    const list = withheld(MACHINE_CATALOGUE);
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]!.reason.length).toBeGreaterThan(0);
  });
});
describe("once chosen, the panel shows that model's native fields", () => {
  const html = render(CHOSEN);
  it("names the chosen device, model and mode, its provenance (DEFAULT-PROFILES item 6), and the dropdown as the way to change", () => {
    expectAll(html, [
      "Room 9 unit",
      "Fixture Panel",
      "Galvanic",
      'data-testid="profile-provenance"',
      "Profile version 1",
      "Confirmed against this studio",
      'data-state="confirmed"',
      'data-testid="machine-select"',
      'data-testid="machine-change"',
      "Choose machine",
    ], ['data-testid="machine-pills"']);
  });
  it("renders native labels and units, the preserved precision, and marks the optional machine-computed field", () => {
    expectAll(html, [
      "Current",
      "(µA)",
      "Time",
      "(s)",
      "Total",
      "whole numbers",
      "1 decimal place",
      "optional",
      "shown by the machine",
    ], ["(device-display)"]);
  });
  it("shows a disputed bound as advisory text, and renders no sixteen mandatory channel rows", () => {
    expectAll(html, ["sources disagree", "Record what the machine shows"], ['role="alert"', "Channel 1", "Channel 16", "Channel 8"]);
    expect(html.toLowerCase()).not.toContain("maximum allowed");
  });
  it("collects no READING, and carries no form, until there is a block to record against", () => {
    expectAll(html, [], ['data-testid="reading-', "<textarea", "<form"]);
  });
});
describe("persisted behaviour and test-store behaviour render differently", () => {
  it("a real studio with no inventory names the missing inventory rather than blaming the studio", () => {
    const html = render({
      scope: SCOPE,
      devices: [],
      inventoryReason:
        "No machine inventory exists in the database yet, so no studio has a registered machine to choose.",
      persistence: NO_PERSISTENCE,
    });
    expect(html).toContain("No machine inventory exists in the database yet");
    expect(html).not.toContain("does not yet know which practitioner and studio is charting");
  });
  it.each([
    ["the real capability reports no, with the reason", NO_PERSISTENCE, ['data-persistence="none"', "Remembered:", "lasts for this form only"]],
    ["a TEST STORE is labelled as one and never as a database", TEST_STORE_PERSISTENCE, ['data-persistence="test-store"', "test store only", "never reported to a practitioner"]],
  ])("%s, and claims no saved selection", (_label, persistence, present) => {
    const html = render({ scope: SCOPE, persistence });
    expectAll(html, present);
    expect(html.toLowerCase()).not.toContain("saved");
  });
});
describe("historical values are untouched by anything here", () => {
  const code = stripComments(ACTIONS);
  it("the machine actions touch no clinical table", () => {
    for (const table of ["session_blocks", "electrolysis_entries", "laser_entries", "sessions", "clients"]) {
      expect(code, `machine setup must not select from ${table}`).not.toMatch(
        new RegExp(`\\.from\\(\\s*["'\`]${table}["'\`]`),
      );
    }
  });
  it("performs no raw DML, and invalidates the cache only after a stored identity write or settings submission", () => {
    expect(code).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    const owners = [...code.matchAll(/revalidatePath\(/g)].map((m) => {
      const fn = code.lastIndexOf("export async function ", m.index);
      return code.slice(fn, fn + 80).match(/function (\w+)/)![1];
    });
    expect(owners.sort()).toEqual(["recordBlockMachineIdentityAction", "recordSetupSubmissionAction"]);
  });
});
describe("with a block to chart against, the entry surface appears", () => {
  const html = render(ENTRY);
  it("renders one input per native field under the machine's own labels, a save control, and the disputed bound as advisory", () => {
    expectAll(html, [
      'data-testid="machine-reading-entry"',
      'data-testid="reading-current"',
      'data-testid="reading-duration"',
      "Current",
      "(µA)",
      "Time",
      'data-testid="machine-reading-save"',
      "Save these settings",
      "sources disagree",
    ]);
    expect(html).not.toMatch(/max="400"/);
  });
  it("keeps a machine-computed field TRANSCRIBABLE, while still labelling it", () => {
    const computed = tagOf(html, "input", "reading-computed");
    expect(computed, "no input was rendered for the computed field").toBeTruthy();
    expect(computed, "a machine-derived reading must still be enterable").not.toContain("disabled");
    expect(tagOf(html, "input", "reading-current")).not.toContain("disabled");
    expectAll(html, ['data-testid="field-machine-shown-computed"', "shown by the machine"]);
  });
});
describe("an obsolete setup is rendered from the RECORDING, never from today's catalogue", () => {
  const unitOf = (html: string): string | null => {
    const m = /120<\/span>(?:<!--[^>]*-->)?<span[^>]*>([^<]*)<\/span>/.exec(from(html, "machine-prior-setup"));
    return m ? m[1]! : null;
  };
  it.each([
    ["a CURRENT-version setup", {}, "µA", []],
    ["an OLDER contract version", { profileVersion: 99 }, "µA", ["field contract has changed", "current"]],
    ["a profile REMOVED from the catalogue", { profileId: "fixture:withdrawn" }, "µA", ["fixture:withdrawn"]],
    ["the READING even when the catalogue would say otherwise", { nativeUnit: "mA" }, "mA", []],
  ])("%s shows the recorded unit", (_label, over, unit, present) => {
    const html = render({ scope: SCOPE, catalogue: CAT, priorSetup: [prior(over)] });
    expect(unitOf(html)).toBe(unit);
    expectAll(html, present);
  });
  it("the recorded PRECISION is preserved too, not re-derived", () => {
    const html = render({
      scope: SCOPE,
      catalogue: CAT,
      priorSetup: [prior({ fieldKey: "duration", value: { kind: "value", value: 300.5 }, decimals: 1, nativeUnit: "s" })],
    });
    expect(from(html, "machine-prior-setup")).toContain("300.5");
    expect(unitOf(render({ scope: SCOPE, catalogue: CAT, priorSetup: [] })), "CONTROL: the unit is read from the history block, not from the page").toBeNull();
  });
});
describe("a stored machine that cannot be used says so", () => {
  it("states the reason, shows nothing as chosen, still offers the picker, and does not claim nothing is remembered", () => {
    const html = render({
      ...BASE,
      persistence: DATABASE_PERSISTENCE,
      unavailableSelection: {
        deviceId: "device-gone",
        reason: "Room 1 demo was taken out of service. Choose a replacement — nothing is selected for you.",
      },
    });
    expectAll(html, [
      'data-testid="machine-selection-not-remembered"',
      "taken out of service",
      'data-testid="machine-select"',
      `value="${DEVICE.deviceId}"`,
    ], ['data-testid="machine-chosen"']);
    expect(from(html, "machine-first-status")).not.toContain("nothing yet");
  });
  it("CONTROL: without it, the panel neither explains nor warns", () => {
    const plain = render({ ...BASE, persistence: DATABASE_PERSISTENCE });
    expect(plain).not.toContain('data-testid="machine-selection-not-remembered"');
    expect(plain).toContain("nothing yet");
  });
});
describe("next-visit guidance names the unit, not just the model", () => {
  const recorded = (over: Record<string, unknown> = {}) => prior({ deviceId: DEVICE.deviceId, ...over });
  it.each([
    ["shows the studio's own name for the recorded unit", { priorSetup: [recorded()], unitNames: UNIT_NAMES }, ['data-testid="prior-setup-unit"', "Room 9 unit", "Fixture Panel"], []],
    ["CONTROL: with no name resolved, the model stands alone", { priorSetup: [recorded()] }, ["Fixture Panel"], ['data-testid="prior-setup-unit"']],
    ["NEVER renders a bare unit id, which is noise to a practitioner", { priorSetup: [recorded({ deviceId: "device-no-longer-listed" })], unitNames: UNIT_NAMES }, ["Fixture Panel"], ["device-no-longer-listed"]],
    ["a name resolved for a RETIRED unit renders like any other", { devices: [], priorSetup: [recorded()], unitNames: UNIT_NAMES }, ["Room 9 unit"], []],
  ])("%s", (_label, props, present, absent) => {
    expectAll(from(render({ ...BASE, ...props }), "machine-prior-setup"), present, absent);
  });
});
describe("the connected wrapper makes NO request until asked, and then forwards the whole context", () => {
  it("renders a trigger stating machine-first as an explicit step, not the panel", () => {
    const html = renderToStaticMarkup(createElement(MachineFirstSetupConnected, {
      clientId: "client-ana",
      sessionId: "session-1",
    }));
    expectAll(html, [
      'data-testid="machine-first-trigger"',
      'data-testid="machine-first-open"',
      "Record which machine you are working on",
      "Choose machine",
    ], ['data-testid="machine-first-panel"']);
  });
  const CONNECTED = stripComments(source("components/machines/machine-first-setup-connected.tsx"));
  const contextFields = (): string[] => {
    const block = /export type MachineSetupContext = \{([\s\S]*?)\n\};/.exec(ACTIONS);
    expect(block, "MachineSetupContext's declaration must be findable").not.toBeNull();
    return stripComments(block![1]!)
      .split("\n")
      // Top-level members only: exactly two spaces of indent. Nested object
      // types sit on one line each, so they cannot be mistaken for members.
      .map((l) => /^ {2}(\w+)\??:/.exec(l)?.[1])
      .filter((n): n is string => Boolean(n));
  };
  it("finds the context's fields, and the wrapper forwards every one of them", () => {
    const fields = contextFields();
    expect(fields.length).toBeGreaterThanOrEqual(8);
    expect(fields).toEqual(expect.arrayContaining(["priorSetup", "unitNames", "recordedSetup", "persistence"]));
    const missing = fields.filter((f) => !new RegExp(`ctx\\.${f}\\b`).test(CONNECTED));
    expect(
      missing,
      `MachineSetupContext fields the wrapper never reads: ${missing.join(", ")}. ` +
        "A field the loader resolves but the wrapper drops makes the feature " +
        "inert in the real route while direct-render tests still pass.",
    ).toEqual([]);
  });
});
describe("choosing the mode on a multi-mode machine", () => {
  const TWO_MODE = withMode("fixture:two-mode", {
    key: "blend",
    nativeLabel: "Blend",
    fields: [{ ...SYNTHETIC.modes[0]!.fields[0]!, key: "blend_current", nativeLabel: "Blend current" }],
  });
  const TWO = { scope: SCOPE, devices: [{ ...DEVICE, profileId: "fixture:two-mode" }], catalogue: [TWO_MODE], initialDeviceId: DEVICE.deviceId };
  it("offers a picker when the machine has more than one active mode, and NO picker with only one", () => {
    expectAll(render(TWO), [
      'data-testid="machine-mode-picker"',
      'data-testid="machine-mode-galvanic"',
      'data-testid="machine-mode-blend"',
    ]);
    expect(render(CHOSEN)).not.toContain('data-testid="machine-mode-picker"');
  });
  it("honours the REMEMBERED mode rather than the profile's first", () => {
    expectAll(render({ ...TWO, initialModeKey: "blend", blockId: "block-1" }), ["Blend current", 'aria-pressed="true"']);
  });
  it("does NOT fall back to the first mode when the recorded one is not this machine's", () => {
    const html = render({ ...TWO, initialModeKey: "a-mode-from-another-profile", blockId: "block-1" });
    expectAll(html, ['data-testid="machine-chosen"', 'data-testid="machine-mode-unresolved"'], ["Blend current", "Current"]);
  });
});
describe("the mode picker is built from the device, not the model", () => {
  const GATED = withMode("fixture:gated", {
    key: "adjunct",
    nativeLabel: "Adjunct",
    requiresInstalledOption: "adjunct-head",
    fields: [{ ...SYNTHETIC.modes[0]!.fields[0]!, key: "current", nativeLabel: "Adjunct current" }],
  });
  const gated = (installedOptions: string[], over: Record<string, unknown> = {}) =>
    render({
      scope: SCOPE,
      devices: [{ ...DEVICE, profileId: "fixture:gated", installedOptions }],
      catalogue: [GATED],
      initialDeviceId: DEVICE.deviceId,
      ...over,
    });
  it("does NOT offer a mode whose option this unit lacks, and DOES once the unit reports the option", () => {
    expectAll(gated([]), [], ['data-testid="machine-mode-adjunct"', 'data-testid="machine-mode-picker"']);
    expectAll(gated(["adjunct-head"]), ['data-testid="machine-mode-picker"', 'data-testid="machine-mode-adjunct"']);
  });
  it("does not SELECT an unsupported mode even when it is remembered", () => {
    expectAll(gated([], { initialModeKey: "adjunct", blockId: "block-1" }), ['data-testid="machine-chosen"'], ["Adjunct current"]);
  });
});
describe("mode and device controls meet DESIGN.md's interaction floor", () => {
  const TWO = withMode("fixture:floor", { key: "second", nativeLabel: "Second" });
  const props = { scope: SCOPE, devices: [{ ...DEVICE, profileId: "fixture:floor" }], catalogue: [TWO] };
  it("the mode control carries the 44px floor and the shared focus treatment, relaxing only behind the explicit pointer-fine opt-in", () => {
    const tag = tagOf(render({ ...props, initialDeviceId: DEVICE.deviceId }), "button", "machine-mode-second");
    expect(tag, "no button rendered for machine-mode-second").toBeTruthy();
    expectAll(tag!, ["min-h-[44px]", "pointer-fine:min-h-8", "focus-visible:"]);
  });
  it("the DEVICE dropdown uses the SHARED control classes, so the touch floor is not re-derived", () => {
    const tag = tagOf(render(props), "select", "machine-select");
    expect(tag, "no machine dropdown was rendered").toBeTruthy();
    expectAll(tag!, ["min-h-[44px]", "text-base", "focus-visible:"]);
  });
});
describe("setting groups in the entry surface", () => {
  const withChannels = (over: Record<string, unknown> = {}): MachineProfile => ({
    ...SYNTHETIC,
    profileId: "fixture:chan",
    channels: { ...SYNTHETIC.channels!, count: 4, ...over },
  });
  const entry = (profile: MachineProfile) =>
    render({ ...ENTRY, devices: [{ ...DEVICE, profileId: profile.profileId }], catalogue: [profile] });
  it("offers the contract's channel identities and only those, Add setting group, and the no-association note", () => {
    const html = entry(withChannels());
    expectAll(html, [
      ...[1, 2, 3, 4].map((c) => `data-testid="setting-group-g1-channel-${c}"`),
      'data-testid="setting-group-add"',
      'data-testid="setting-group-g1-no-channels"',
      "not as every",
    ], ['data-testid="setting-group-g1-channel-5"']);
  });
  it("the channel controls and the reading input carry the shared touch floor, without shrinking the type", () => {
    const html = entry(withChannels());
    expect(tagOf(html, "button", "setting-group-g1-channel-2")).toContain("min-h-[44px]");
    expectAll(tagOf(html, "input", "reading-current")!, ["min-h-[44px]", "text-base"]);
  });
  it("does NOT offer Add setting group when the model has channels but no distinct groups", () => {
    const html = entry(withChannels({ supportsDistinctSettingGroups: false }));
    expectAll(html, ['data-testid="setting-group-g1-channel-1"'], ['data-testid="setting-group-add"']);
  });
  it("KEEPS THE SIMPLE PATH for a model with no channel structure: no groups, no channels, no heading", () => {
    const html = entry({ ...SYNTHETIC, profileId: "fixture:nochan", channels: undefined });
    expectAll(html, ['data-testid="reading-current"'], [
      'data-testid="setting-group-add"',
      "channel-1",
      'data-testid="reading-g1-current"',
      "Setting group 1",
    ]);
  });
});
describe("the machine dropdown", () => {
  it("does not offer a device from another studio", () => {
    const other = render({ ...BASE, scope: { studioId: "studio-elsewhere", practitionerId: "pract-synthetic" } });
    expect(other).not.toContain("Room 9 unit");
    expect(other).toContain("has no registered machine on a reviewed profile");
  });
  const SECOND: StudioDevice = { ...DEVICE, deviceId: "room-3", displayName: "Room 3 unit" };
  const MSG = "We could not check whether this is available right now. Please try again in a moment.";
  it("is ALWAYS VISIBLE and LABELLED, inviting the machine-first choice with the studio's own device and its exact model, and offering the empty state that clears a choice", () => {
    expectAll(render(BASE), ['data-testid="machine-select"', "Machine", "Choose the machine you are working on", "Room 9 unit", "Fixture Panel"]);
    expectAll(render(CHOSEN), ['data-testid="machine-select"', '<option value="">', "Choose machine"]);
  });
  it("names the UNIT first and the model second", () => {
    const option = from(render(BASE), "machine-select");
    const text = option.slice(option.indexOf('<option value="room-9"'), option.indexOf("</option>", option.indexOf('<option value="room-9"')));
    expect(text).toContain("Room 9 unit");
    expect(text).toContain("Fixture Panel");
    expect(text.indexOf("Room 9 unit"), "the unit name comes first").toBeLessThan(text.indexOf("Fixture Panel"));
  });
  it("lists every usable unit, and EXCLUDES a retired one, which selectableDevices already filters", () => {
    expectAll(render({ ...BASE, devices: [DEVICE, SECOND] }), ['value="room-9"', 'value="room-3"']);
    const html = render({ ...BASE, devices: [DEVICE, { ...SECOND, retiredAt: "2026-10-01T00:00:00Z" }] });
    expect(html).toContain('value="room-9"');
    expect(html, "a retired unit must not be offered").not.toContain('value="room-3"');
  });
  it("initialises from the REMEMBERED unit when it is still usable", () => {
    const html = render({ ...BASE, devices: [DEVICE, SECOND], initialDeviceId: SECOND.deviceId });
    expect(html.slice(html.indexOf('data-testid="machine-select"') - 400, html.indexOf("</select>"))).toMatch(/room-3/);
  });
  it("is DISABLED with a reason when the studio has nothing usable", () => {
    expectAll(render({ ...BASE, devices: [], inventoryReason: "This studio has no machine registered yet." }), ["disabled", "no machine registered yet"]);
  });
  it("says the rollout could not be read beside the choices, even when the studio HAS another selectable machine", () => {
    expectAll(render({ ...BASE, rolloutNotice: MSG }), ['data-testid="machine-rollout-unavailable"', "We could not check whether this is available"]);
    expect(render(BASE)).not.toContain("machine-rollout-unavailable");
  });
  it("with NOTHING selectable the reason shows once and the separate notice is absent", () => {
    const html = render({ ...BASE, devices: [], inventoryReason: MSG, rolloutNotice: MSG });
    expect(html.split("We could not check whether this is available").length - 1).toBe(2);
    expect(html).not.toContain("machine-rollout-unavailable");
  });
  it("a restored selection naming a unit that is NOT listed (the rollout is Off and the unit left the list) renders cleanly: no crash, no ghost option, nothing chosen", () => {
    const html = render({ ...BASE, restoredSelection: { deviceId: "unit-not-listed", modeKey: "multiplex" } });
    expectAll(html, ['data-testid="machine-select"', "Choose machine", DEVICE.displayName], ["unit-not-listed", "no longer available", "machine-mode"]);
  });
});
describe("the Previous treatment reference", () => {
  const props = { ...BASE, priorSetup: [prior({ deviceId: DEVICE.deviceId, channels: [2] })], unitNames: UNIT_NAMES };
  it("names the machine, mode, value, unit and recorded channels, labelled as PREVIOUS, not today's entries, and DATED without a server-rendered year", () => {
    const html = render(props);
    expectAll(html, [
      'data-testid="machine-prior-setup"',
      "Previous treatment",
      "Fixture Panel",
      "Galvanic",
      "120",
      "µA",
      "Channels 2",
      'data-testid="prior-setup-reference-note"',
      'data-testid="prior-setup-when"',
    ], ["Last recorded setup"]);
    expect(html).toMatch(/not today/);
    expect(html).toMatch(/s entries/);
    expect(html).toMatch(/reference only/i);
    expect(html, "a year was rendered on the SERVER, which is the hydration hazard").not.toMatch(/\b20\d{2}\b/);
  });
  it("does NOT pre-fill today's entry fields from it", () => {
    const input = tagOf(render({ ...ENTRY, ...props }), "input", "reading-current");
    expect(input, "no entry input was rendered").toBeTruthy();
    expect(input, "today's field must start empty").toMatch(/value=""|(?!.*value=)/);
    expect(input, "the previous 120 must not be pre-filled").not.toContain('value="120"');
  });
  it("renders nothing at all when there is no history, nor any record of this treatment", () => {
    expectAll(render(BASE), [], [
      'data-testid="machine-prior-setup"',
      "Previous treatment",
      'data-testid="machine-recorded-setups"',
      "Recorded this treatment",
    ]);
  });
});
describe("the panel shows what is already recorded on this block", () => {
  const recorded = [
    {
      ...prior({ deviceId: DEVICE.deviceId, blockId: "block-1", recordedAt: "2026-10-14T14:00:00Z" }),
      captureId: "cap-1",
      revision: 1,
      value: { kind: "value" as const, value: 120 },
    },
  ];
  it("renders the recorded surface, naming the unit from the SAME map that names the prior one", () => {
    const html = render({ ...BASE, recordedSetup: recorded, unitNames: UNIT_NAMES });
    expectAll(html, ['data-testid="machine-recorded-setups"', "Recorded this treatment"]);
    expect(from(html, "machine-recorded-setups")).toContain("Room 9 unit");
  });
  it("puts TODAY'S RECORD ABOVE last visit's reference", () => {
    const html = render({
      ...BASE,
      recordedSetup: recorded,
      priorSetup: recorded.map((r) => ({ ...r, blockId: "older-block" })),
      unitNames: UNIT_NAMES,
    });
    const recordedAt = html.indexOf('data-testid="machine-recorded-setups"');
    const priorAt = html.indexOf('data-testid="machine-prior-setup"');
    expect(recordedAt).toBeGreaterThan(-1);
    expect(priorAt).toBeGreaterThan(-1);
    expect(recordedAt, "today's record must come first").toBeLessThan(priorAt);
  });
});
describe("the unit used at the last visit is offered, not selected", () => {
  const base = { ...BASE, persistence: DATABASE_PERSISTENCE };
  const OFFER = { deviceId: DEVICE.deviceId, displayName: DEVICE.displayName };
  it("shows the offer and a button, with nothing chosen", () => {
    expectAll(render({ ...base, suggestedMachine: OFFER }), [
      'data-testid="machine-suggestion"',
      "Last used for this client: Room 9 unit",
      'data-testid="machine-suggestion-use"',
    ], ['data-testid="machine-chosen"']);
  });
  it.each([
    ["once a machine is chosen", { suggestedMachine: OFFER, initialDeviceId: DEVICE.deviceId }],
    ["beside an unusable stored machine", { suggestedMachine: OFFER, unavailableSelection: { deviceId: "device-gone", reason: "taken out of service" } }],
    ["when the picker would not list that unit", { suggestedMachine: { deviceId: "not-listed", displayName: "Ghost" } }],
    ["(CONTROL) without an offer", {}],
  ])("is hidden %s", (_label, over) => {
    expect(render({ ...base, ...over })).not.toContain('data-testid="machine-suggestion"');
  });
});
describe("a reopened visit restores its last saved machine", () => {
  const base = {
    ...BASE,
    devices: [DEVICE, { ...DEVICE, deviceId: "room-2", displayName: "Room 2 unit" }],
    persistence: DATABASE_PERSISTENCE,
    initialDeviceId: "room-2",
  };
  it("selects the restored unit over the practitioner's remembered one, resolving its offered mode, without claiming it is what is remembered", () => {
    const html = render({ ...base, restoredSelection: { deviceId: "room-9", modeKey: "galvanic" } });
    expectAll(html, ['data-testid="machine-chosen"', "Room 9 unit", "Galvanic"], ["machine-mode-unresolved"]);
    expect(html).toMatch(/<option value="room-9" selected/);
    expect(from(html, "machine-first-status")).not.toContain("Room 9 unit");
    const plain = render(base);
    expect(plain, "CONTROL: without a restored selection the remembered unit applies").toMatch(/<option value="room-2" selected/);
    expect(plain).not.toMatch(/<option value="room-9" selected/);
  });
  it("a recorded mode the unit does not offer shows the unresolved state and no mode's fields, never another mode", () => {
    const html = render({ ...CHOSEN, persistence: DATABASE_PERSISTENCE, restoredSelection: { deviceId: "room-9", modeKey: "not-a-mode" } });
    expectAll(html, [
      'data-testid="machine-mode-unresolved"',
      "Recorded mode not available on this machine",
      'data-testid="machine-mode-picker"',
    ], ["machine-reading-entry"]);
    expect(html, "F3: the copy claims nothing about the record").not.toContain("nothing has been changed");
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="machine-mode-galvanic"|data-testid="machine-mode-galvanic"[^>]*aria-pressed="false"/);
  });
});
describe("the owner hint says what to send for an unlisted model", () => {
  const props = { scope: SCOPE, devices: [], catalogue: CAT };
  const owner = render({ ...props, canManageMachines: true });
  it("lists every input the sheet asks for, keeps the reviewed-only truth, asks for no client details, and says sending starts a review", () => {
    expectAll(owner, [
      'data-testid="machine-owner-hint"',
      "manufacturer",
      "exact model",
      "variant",
      "label on your unit",
      "modes",
      "field names and units",
      "manual page or a photo",
      "only models that have passed their evidence review",
      "Never include client details",
      "no client on screen",
      "starts a review; it does not add the model",
    ]);
  });
  it("renders EXACTLY the shared owner-input wording after the ownership sentence", () => {
    const inner = owner.match(/data-testid="machine-owner-hint"[^>]*>([\s\S]*?)<\/p>/);
    expect(inner, "the owner hint is not rendered").toBeTruthy();
    const text = inner![1]!.replace(/<!--.*?-->/g, "").replace(/\s+/g, " ").trim();
    expect(text).toBe(`You own this studio, so you can register its machines. ${OWNER_INPUT_REQUEST}`);
  });
  it("is shown to the owner only", () => {
    expect(render(props)).not.toContain("machine-owner-hint");
  });
});
