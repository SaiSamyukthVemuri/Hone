import { describe, expect, it } from "vitest";

import type { MachineProfile } from "@/lib/machines/profile-contract";

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MachineReadingEntry } = await import(
  "@/components/machines/machine-reading-entry"
);

const PROFILE = {
  profileId: "fixture:baseline",
  version: 1,
  family: "Synthetic/Demo",
  manufacturer: "Fixture",
  model: "Baseline",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  channels: {
    count: 4,
    nativeLabel: "Probe",
    associationRequired: false,
    supportsDistinctSettingGroups: true,
    verification: "device-confirmed",
    evidence: [],
  },
  evidence: [],
  modes: [
    {
      key: "galvanic",
      nativeLabel: "Galvanic",
      stages: [],
      fields: [
        {
          key: "current",
          nativeLabel: "Current",
          unit: "µA",
          decimals: 0,
          quantity: "current",
          scope: "per-channel",
          optional: false,
          editable: true,
          source: "practitioner-entered",
          advisory: ["Current is documented in microamps."],
        },
        {
          key: "duration",
          nativeLabel: "Time",
          unit: "s",
          decimals: 1,
          quantity: "duration",
          scope: "per-channel",
          optional: true,
          editable: true,
          source: "practitioner-entered",
          advisory: [],
        },
      ],
    },
  ],
} as unknown as MachineProfile;

const html = renderToStaticMarkup(
  createElement(MachineReadingEntry, {
    profile: PROFILE,
    mode: PROFILE.modes[0]!,
    blockId: "block-1",
    deviceId: "dev-1",
    recordedGroups: [],
    onRecord: async () => ({ ok: true }),
    mintKey: () => "k1",
  }),
);

const testids = [...html.matchAll(/data-testid="([^"]+)"/g)].map((m) => m[1]!);
const text = html
  .replace(/<[^>]+>/g, "\u0001")
  .split("\u0001")
  .map((t) => t.trim())
  .filter(Boolean);

const BASELINE_TESTIDS = [
  "machine-reading-entry",
  "setting-group-g1",
  "setting-group-g1-channel-1",
  "setting-group-g1-channel-2",
  "setting-group-g1-channel-3",
  "setting-group-g1-channel-4",
  "setting-group-g1-no-channels",
  "field-label-current",
  "field-unit-current",
  "reading-current",
  "field-label-duration",
  "field-unit-duration",
  "reading-duration",
  "setting-group-add",
  "machine-reading-save",
];

const BASELINE_TEXT = [
  "Probes these settings applied to",
  "1",
  "2",
  "3",
  "4",
  "No probe recorded for this group. This is saved as no association — not as every probe.",
  "Galvanic",
  "Current",
  "(µA)",
  "Time",
  "(s)",
  "optional",
  "Add setting group",
  "Save these settings",
  "Enter every required field before saving.",
];

describe("the entry form's render is unchanged by the extraction", () => {
  it("emits the same testids, in the same order", () => {
    expect(testids).toEqual(BASELINE_TESTIDS);
  });

  it("shows the same words, in the same order", () => {
    expect(text).toEqual(BASELINE_TEXT);
  });

  it("is not vacuous: the fixture really renders the form", () => {
    expect(testids.length).toBeGreaterThan(10);
    expect(html).toContain('data-testid="machine-reading-entry"');
    expect(html).toContain("Save these settings");
  });
});
