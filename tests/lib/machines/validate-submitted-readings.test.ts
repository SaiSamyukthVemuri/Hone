import { describe, expect, it, vi } from "vitest";

import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";
import type { ReadingSubmission } from "@/lib/machines/machine-queries";

const runtimeCatalogue = vi.hoisted(() => ({ value: [] as MachineProfile[] }));
vi.mock("@/lib/machines/synthetic-profile", () => ({
  catalogueForRuntime: () => runtimeCatalogue.value,
}));

const { validateSubmittedReadings } = await import(
  "@/lib/machines/validate-submitted-readings"
);

const FX_EVIDENCE = [
  {
    id: "fx",
    kind: "studio-device-photo" as const,
    consultedOn: "2026-10-18",
    establishes: "Nothing about a real machine.",
  },
];

const field = {
  key: "current",
  nativeLabel: "Current",
  quantity: "current" as const,
  unit: "mA" as const,
  decimals: 1,
  optional: false,
  expectedSource: "practitioner-entered" as const,
  editable: true,
  verification: "device-confirmed" as const,
  evidence: ["fx"],
};

function profileWith(channels: Record<string, unknown> | undefined): MachineProfile {
  return {
    profileId: "fixture:submit",
    version: 1,
    family: "Dectro/Apilus",
    manufacturer: "Fixture",
    model: "Submit",
    availability: "active",
    verification: "device-confirmed",
    frequency: { kind: "not-applicable" },
    evidence: FX_EVIDENCE,
    openQuestions: [],
    ...(channels ? { channels } : {}),
    modes: [
      {
        key: "m",
        nativeLabel: "M",
        family: "thermolysis",
        availability: "active",
        verification: "device-confirmed",
        evidence: ["fx"],
        stages: [],
        fields: [field],
      },
    ],
  } as unknown as MachineProfile;
}

const REQUIRES_CHANNEL = profileWith({
  count: 4,
  nativeLabel: "Channel",
  associationRequired: true,
  supportsDistinctSettingGroups: true,
  verification: "device-confirmed",
  evidence: ["fx"],
});

const OPTIONAL_CHANNEL = profileWith({
  count: 4,
  nativeLabel: "Channel",
  associationRequired: false,
  supportsDistinctSettingGroups: true,
  verification: "device-confirmed",
  evidence: ["fx"],
});

const NO_CHANNELS = profileWith(undefined);

const device: StudioDevice = {
  deviceId: "dev-1",
  studioId: "studio-1",
  profileId: "fixture:submit",
  profileVersion: 1,
  displayName: "Room 1 fixture",
  installedOptions: [],
  retiredAt: null,
};

const reading: ReadingSubmission = {
  stageKey: null,
  fieldKey: "current",
  value: { kind: "value", value: 1.2 },
  observationSource: "practitioner-entered",
};

const run = (
  profile: MachineProfile,
  channels: number[],
  readings: readonly ReadingSubmission[] = [reading],
) => {
  runtimeCatalogue.value = [profile];
  return validateSubmittedReadings(device, profile, "m", readings, channels);
};

const errorOf = (
  out: ReturnType<typeof validateSubmittedReadings>,
): string | null => ("error" in out ? out.error : null);

describe("ANTI-VACUITY: the fixture really is the contract under test", () => {
  it("the fixture profile resolves, so no case can fail on 'unknown model'", () => {
    const out = run(OPTIONAL_CHANNEL, []);
    expect(errorOf(out), "the fixture is not in the catalogue the validator reads").toBeNull();
  });

  it("and an unpublished profile DOES fail on resolution, so the check above is real", () => {
    runtimeCatalogue.value = [];
    const out = validateSubmittedReadings(
      device,
      OPTIONAL_CHANNEL,
      "m",
      [reading],
      [],
    );
    expect(errorOf(out)).toMatch(/No catalogue profile/);
  });
});

describe("a group that NAMES its channels satisfies a mandatory association", () => {
  it("is accepted when the group named one", () => {
    const out = run(REQUIRES_CHANNEL, [2]);
    expect(
      errorOf(out),
      "a valid group that DID pick a channel was refused, so the save is blocked",
    ).toBeNull();
    expect("rows" in out && out.rows).toHaveLength(1);
  });

  it("and when it named several, which is what a group may do", () => {
    const out = run(REQUIRES_CHANNEL, [3, 4]);
    expect(errorOf(out)).toBeNull();
  });

  it("and the row is still built, with the machine's own unit and precision", () => {
    const out = run(REQUIRES_CHANNEL, [2]);
    expect("rows" in out).toBe(true);
    if ("rows" in out) {
      expect(out.rows).toHaveLength(1);
      expect(out.rows[0]).toMatchObject({
        fieldKey: "current",
        nativeUnit: "mA",
        decimals: 1,
      });
      expect(out.rows[0]).not.toHaveProperty("channel");
    }
  });
});

describe("but an UNASSOCIATED group is still refused when the contract requires one", () => {
  it("an empty channel list is refused", () => {
    const out = run(REQUIRES_CHANNEL, []);
    expect(errorOf(out), "an unassociated group was accepted").toMatch(
      /requires each reading to name one/,
    );
  });

  it("CONTROL: the same empty list is fine when the contract does NOT require one", () => {
    expect(errorOf(run(OPTIONAL_CHANNEL, []))).toBeNull();
  });

  it("CONTROL: and fine for a profile with no channels at all", () => {
    expect(errorOf(run(NO_CHANNELS, []))).toBeNull();
  });

  it("an ABSENT reading is not forced to name a channel", () => {
    const absent: ReadingSubmission = {
      stageKey: null,
      fieldKey: "current",
      value: { kind: "absent", reason: "not-recorded" },
      observationSource: "practitioner-entered",
    };
    expect(errorOf(run(REQUIRES_CHANNEL, [], [absent]))).toBeNull();
  });
});

describe("and the channel itself is still validated, not merely counted", () => {
  it("a channel outside the model's count is refused", () => {
    const out = run(REQUIRES_CHANNEL, [9]);
    expect(
      errorOf(out),
      "channel 9 on a 4-channel model was accepted",
    ).toMatch(/channel/i);
  });

  it("a channel on a profile with NO channels is refused", () => {
    const out = run(NO_CHANNELS, [1]);
    expect(
      errorOf(out),
      "a channel was accepted on a model that has none - a probe-holder outlet is not a channel",
    ).toMatch(/no independently controlled channels/);
  });

  it("a LATER channel in the list is refused too, not just the first", () => {
    const out = run(REQUIRES_CHANNEL, [2, 9]);
    expect(
      errorOf(out),
      "only the first named channel was validated, so channel 9 was accepted",
    ).toMatch(/channel/i);
  });

  it("a malformed channel is refused", () => {
    expect(errorOf(run(REQUIRES_CHANNEL, [0]))).toMatch(/channel/i);
    expect(errorOf(run(REQUIRES_CHANNEL, [1.5]))).toMatch(/channel/i);
  });
});
