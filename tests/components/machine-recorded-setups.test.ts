import { readdirSync, readFileSync } from "node:fs";
import nodePath from "node:path";

import { describe, expect, it } from "vitest";

import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { RecordedReading } from "@/lib/machines/machine-queries";

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MachinePriorSetup } = await import(
  "@/components/machines/machine-prior-setup"
);
const { MachineRecordedSetups } = await import(
  "@/components/machines/machine-recorded-setups"
);

const PROFILE: MachineProfile = {
  profileId: "fixture:recorded",
  version: 2,
  family: "Synthetic/Demo",
  manufacturer: "Fixture",
  model: "Recorded",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  channels: { kind: "independent", count: 4 },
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
          advisory: [],
        },
        {
          key: "duration",
          nativeLabel: "Time",
          unit: "s",
          decimals: 1,
          quantity: "duration",
          scope: "per-channel",
          optional: false,
          editable: true,
          source: "practitioner-entered",
          advisory: [],
        },
      ],
    },
  ],
} as unknown as MachineProfile;

const CAT = [PROFILE];

const CLOCK = /\d{1,2}:\d{2}\s?(AM|PM|am|pm)?/;

const base = {
  blockId: "block-1",
  deviceId: "dev-1",
  profileId: "fixture:recorded",
  profileVersion: 2,
  modeKey: "galvanic",
  stageKey: null,
  nativeUnit: "µA",
  decimals: 0,
};

function reading(o: {
  captureId?: string | null;
  groupKey?: string;
  revision?: number;
  recordedAt: string;
  fieldKey?: string;
  value?: number;
  absent?: "not-recorded" | "not-applicable" | "not-legible";
  channels?: number[];
  profileVersion?: number;
  nativeUnit?: string;
  decimals?: number;
}): RecordedReading {
  return {
    ...base,
    captureId: o.captureId === undefined ? "cap-1" : o.captureId,
    groupKey: o.groupKey ?? "g1",
    revision: o.revision ?? 1,
    recordedAt: o.recordedAt,
    fieldKey: o.fieldKey ?? "current",
    channels: o.channels ?? [],
    profileVersion: o.profileVersion ?? base.profileVersion,
    nativeUnit: o.nativeUnit ?? base.nativeUnit,
    decimals: o.decimals ?? base.decimals,
    value:
      o.absent !== undefined
        ? { kind: "absent", reason: o.absent }
        : { kind: "value", value: o.value ?? 120 },
  } as RecordedReading;
}

const render = (props: {
  readings: RecordedReading[];
  catalogue?: readonly MachineProfile[];
  unitNames?: Record<string, string>;
  unavailable?: boolean;
}) =>
  renderToStaticMarkup(
    createElement(MachineRecordedSetups, {
      catalogue: CAT,
      ...props,
    }),
  );

describe("with nothing recorded", () => {
  it("renders NOTHING AT ALL, not an empty section", () => {
    expect(render({ readings: [] })).toBe("");
  });
});

describe("one capture", () => {
  const html = render({
    readings: [
      reading({ recordedAt: "2026-10-14T14:00:00Z", fieldKey: "current", value: 120 }),
      reading({
        recordedAt: "2026-10-14T14:00:00Z",
        fieldKey: "duration",
        value: 300.5,
        nativeUnit: "s",
        decimals: 1,
      }),
    ],
    unitNames: { "dev-1": "Room 1 unit" },
  });

  it("says it is THIS treatment, not a previous one", () => {
    expect(html).toContain('data-testid="machine-recorded-setups"');
    expect(html).toContain("Recorded this treatment");
    expect(html).not.toContain("Previous treatment");
    expect(html).not.toMatch(/reference only/i);
  });

  it("states that a capture is PERMANENT, which is what decides what she does next", () => {
    expect(html).toContain('data-testid="recorded-setups-note"');
    expect(html).toMatch(/permanent/i);
    expect(html).toMatch(/cannot be edited/i);
    expect(html).toMatch(/One capture is recorded/);
  });

  it("shows the machine's OWN labels and units", () => {
    expect(html).toContain("Current");
    expect(html).toContain("µA");
    expect(html).toContain("Time");
    expect(html).toContain("300.5");
    expect(html).toContain("120");
  });

  it("shows the TIME OF DAY of that capture", () => {
    expect(html).toContain('data-testid="recorded-capture-when"');
    expect(
      html,
      "a locale-formatted clock time was rendered on the SERVER, which is the hydration hazard",
    ).not.toMatch(CLOCK);
  });

  it("names the physical unit the studio knows", () => {
    expect(html).toContain("Room 1 unit");
    expect(html).not.toContain("dev-1");
  });

  it("shows NO unit at all when the studio has no name for it", () => {
    const unnamed = render({
      readings: [reading({ recordedAt: "2026-10-14T14:00:00Z", value: 120 })],
    });
    expect(unnamed).toContain('data-testid="machine-recorded-setups"');
    expect(unnamed, "a bare device id reached the practitioner").not.toContain(
      "dev-1",
    );
    expect(unnamed).toContain("120");
  });

  it("does NOT label a first capture as a revision", () => {
    expect(html).not.toMatch(/capture 1\b/);
  });

  it("shows no CHANGED section when nothing changed", () => {
    expect(html).not.toContain('data-testid="recorded-changes"');
    expect(html).not.toContain("Changed during this treatment");
  });
});

describe("two setting groups of one save", () => {
  const at = "2026-10-14T14:00:00Z";
  const html = render({
    readings: [
      reading({ captureId: "cap-a", groupKey: "g1", channels: [1, 2], recordedAt: at, value: 120 }),
      reading({ captureId: "cap-b", groupKey: "g2", channels: [3, 4], recordedAt: at, value: 80 }),
    ],
  });

  it("renders TWO entries, never one", () => {
    expect(html).toContain('data-testid="recorded-capture-g1-1"');
    expect(html).toContain('data-testid="recorded-capture-g2-1"');
    expect(html).toMatch(/2 captures are recorded/);
  });

  it("keeps each group's channels with its own values", () => {
    expect(html).toContain("Channels 1, 2");
    expect(html).toContain("Channels 3, 4");
  });

  it("does NOT call one probe's setting a change in the other's", () => {
    expect(html).not.toContain('data-testid="recorded-changes"');
  });
});

describe("a setting changed during the treatment", () => {
  const html = render({
    readings: [
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-14T14:00:00Z", value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T14:30:00Z", value: 150 }),
    ],
  });

  it("names the change, both values, and when", () => {
    expect(html).toContain('data-testid="recorded-changes"');
    expect(html).toContain("Changed during this treatment");
    expect(html).toContain('data-testid="recorded-change-g1-current"');
    expect(html).toContain("120");
    expect(html).toContain("150");
    expect(
      html,
      "a locale-formatted clock time was rendered on the SERVER",
    ).not.toMatch(CLOCK);
  });

  it("marks the later capture as a revision, and keeps the earlier one", () => {
    expect(html).toContain('data-testid="recorded-capture-g1-1"');
    expect(html).toContain('data-testid="recorded-capture-g1-2"');
    expect(html).toMatch(/capture 2/);
  });

  it("prints each side's OWN recorded unit", () => {
    const line = html.slice(html.indexOf('data-testid="recorded-change-g1-current"'));
    const upto = line.slice(0, line.indexOf("</li>"));
    expect((upto.match(/µA/g) ?? []).length).toBe(2);
  });
});

describe("a setting RE-READ at the same value", () => {
  const html = render({
    readings: [
      reading({ captureId: "cap-1", revision: 1, recordedAt: "2026-10-14T14:00:00Z", value: 120 }),
      reading({ captureId: "cap-2", revision: 2, recordedAt: "2026-10-14T14:30:00Z", value: 120 }),
    ],
  });

  it("shows BOTH captures, because both are in the record", () => {
    expect(html).toContain('data-testid="recorded-capture-g1-1"');
    expect(html).toContain('data-testid="recorded-capture-g1-2"');
  });

  it("does NOT call it a change", () => {
    expect(html).not.toContain('data-testid="recorded-changes"');
    expect(html).not.toContain("Changed during this treatment");
  });
});

describe("a capture recorded under an older field contract", () => {
  const html = render({
    readings: [
      reading({
        recordedAt: "2026-10-14T14:00:00Z",
        profileVersion: 1,
        fieldKey: "current",
        value: 120,
        nativeUnit: "mA",
      }),
    ],
  });

  it("shows the RECORDED key, not today's label", () => {
    expect(html).toContain("current");
    expect(html).not.toContain(">Current<");
  });

  it("shows the RECORDED unit, not the catalogue's", () => {
    expect(html).toContain("mA");
    expect(html).not.toContain("µA");
  });

  it("says the contract has changed, so the keys are explained", () => {
    expect(html).toMatch(/field contract has changed/i);
  });
});

describe("an absence is rendered as what it is", () => {
  it("names the reason rather than printing a number", () => {
    const html = render({
      readings: [reading({ recordedAt: "2026-10-14T14:00:00Z", absent: "not-legible" })],
    });
    expect(html).toContain("not legible");
    expect(html).not.toMatch(/\b120\b/);
  });
});

describe("a reading with NO capture id", () => {
  it("is still shown, and separate captures are not merged", () => {
    const html = render({
      readings: [
        reading({ captureId: null, revision: 1, recordedAt: "2026-10-14T13:00:00Z", value: 100 }),
        reading({ captureId: null, revision: 2, recordedAt: "2026-10-14T13:30:00Z", value: 110 }),
      ],
    });
    expect(html).toContain('data-testid="recorded-capture-g1-1"');
    expect(html).toContain('data-testid="recorded-capture-g1-2"');
    expect(html).toMatch(/2 captures are recorded/);
  });
});

describe("the unit sentinels are never printed as if they were units", () => {

  it("renders a device-display reading with its value and NO unit", () => {
    const html = render({
      readings: [
        reading({
          recordedAt: "2026-10-14T14:00:00Z",
          fieldKey: "current",
          value: 125,
          nativeUnit: "device-display",
          decimals: 2,
        }),
      ],
    });
    expect(html, "the sentinel reached the screen").not.toContain("device-display");
    expect(html, "the value must survive the repair").toMatch(/125/);
  });

  it("renders a `none` reading the same way", () => {
    const html = render({
      readings: [
        reading({ recordedAt: "2026-10-14T14:00:00Z", value: 7, nativeUnit: "none" }),
      ],
    });
    expect(html).not.toMatch(/>\s*none\s*</);
    expect(html).toMatch(/\b7\b/);
  });

  it("CONTROL: a real unit is still printed, including a historical one", () => {
    const html = render({
      readings: [
        reading({ recordedAt: "2026-10-14T14:00:00Z", value: 5, nativeUnit: "ms" }),
      ],
    });
    expect(html).toContain("ms");
  });

  it("applies it to the CHANGE summary too, which had the same defect", () => {
    const html = render({
      readings: [
        reading({
          captureId: "cap-1",
          revision: 1,
          recordedAt: "2026-10-14T13:00:00Z",
          fieldKey: "current",
          value: 110,
          nativeUnit: "device-display",
        }),
        reading({
          captureId: "cap-2",
          revision: 2,
          recordedAt: "2026-10-14T13:30:00Z",
          fieldKey: "current",
          value: 140,
          nativeUnit: "device-display",
        }),
      ],
    });
    expect(html).toContain('data-testid="recorded-changes"');
    expect(html, "the change line printed the sentinel").not.toContain(
      "device-display",
    );
    expect(html).toMatch(/110/);
    expect(html).toMatch(/140/);
  });
});

describe("a failed read is not the same as nothing recorded", () => {

  it("says the record could not be read, instead of rendering nothing", () => {
    const html = render({ readings: [], unavailable: true });
    expect(html).toContain('data-testid="machine-recorded-setups-unavailable"');
    expect(html).toMatch(/could not be read/i);
  });

  it("warns against re-entering, which is the decision at stake", () => {
    const html = render({ readings: [], unavailable: true });
    expect(html).toMatch(/NOT the same as nothing being recorded/i);
    expect(html).toMatch(/appends/i);
  });

  it("is DISTINGUISHABLE from the empty case, which still renders nothing", () => {
    const empty = render({ readings: [] });
    expect(empty).toBe("");
    const failed = render({ readings: [], unavailable: true });
    expect(failed).not.toBe("");
  });

  it("CONTROL: a successful read with captures is unaffected", () => {
    const html = render({
      readings: [reading({ recordedAt: "2026-10-14T14:00:00Z", value: 120 })],
    });
    expect(html).toContain('data-testid="machine-recorded-setups"');
    expect(html).not.toContain("machine-recorded-setups-unavailable");
    expect(html).toMatch(/120/);
  });
});

describe("MachinePriorSetup · the guidance read failed", () => {
  const priorRender = (props: {
    readings: RecordedReading[];
    unavailable?: boolean;
    unitNames?: Record<string, string>;
  }) =>
    renderToStaticMarkup(
      createElement(MachinePriorSetup, { catalogue: CAT, ...props }),
    );

  it("says it could not load, instead of rendering nothing", () => {
    const html = priorRender({ readings: [], unavailable: true });
    expect(html).toContain('data-testid="machine-prior-setup-unavailable"');
    expect(html).toMatch(/could not be loaded/i);
  });

  it("says outright that this does NOT mean there are none", () => {
    const html = priorRender({ readings: [], unavailable: true });
    expect(html).toMatch(/does NOT mean there are none/i);
  });

  it("is DISTINGUISHABLE from the empty case, in both directions", () => {
    expect(priorRender({ readings: [] })).toBe("");
    expect(priorRender({ readings: [], unavailable: true })).not.toBe("");
  });

  it("CONTROL: a successful read with readings is unaffected", () => {
    const html = priorRender({ readings: [reading({ recordedAt: "2026-10-14T14:00:00Z", value: 120 })] });
    expect(html).toContain('data-testid="machine-prior-setup"');
    expect(html).not.toContain("machine-prior-setup-unavailable");
  });
});

describe("the recorded source is shown, not inferred", () => {
  const sourced = (source: string | null): RecordedReading[] => [
    {
      ...reading({ recordedAt: "2026-10-16T10:00:00Z" }),
      observationSource: source,
    } as RecordedReading,
  ];

  it("an ESTIMATED value says so", () => {
    const html = render({ readings: sourced("estimated") });
    expect(html).toContain('data-testid="recorded-source-current"');
    expect(html).toMatch(/estimated/i);
  });

  it("and is DISTINGUISHABLE from one read off the machine", () => {
    const estimated = render({ readings: sourced("estimated") });
    const displayed = render({ readings: sourced("machine-displayed") });
    expect(estimated).not.toBe(displayed);
    expect(displayed).toMatch(/from the machine display/i);
  });

  it("a row from before the column existed invents nothing", () => {
    expect(render({ readings: sourced(null) })).not.toContain(
      "recorded-source-current",
    );
  });

  it("an UNKNOWN source renders nothing rather than something wrong", () => {
    expect(render({ readings: sourced("telepathy") })).not.toContain(
      "recorded-source-current",
    );
  });

  it("PREVIOUS TREATMENT carries the same rule", () => {
    const html = renderToStaticMarkup(
      createElement(MachinePriorSetup, {
        catalogue: CAT,
        readings: sourced("estimated"),
      }),
    );
    expect(html).toContain('data-testid="prior-source-current"');
    expect(html).toMatch(/estimated/i);
  });
});

describe("the prior-setup date agrees with itself", () => {
  const nearMidnightUtc = "2026-10-17T02:30:00Z";

  const renderAt = (recordedAt: string) =>
    renderToStaticMarkup(
      createElement(MachinePriorSetup, {
        catalogue: CAT,
        readings: [
          { ...reading({ recordedAt }), observationSource: null } as RecordedReading,
        ],
      }),
    );

  it("renders NO day on the server, so there is none to disagree with", () => {
    const html = renderAt(nearMidnightUtc);
    expect(html, "the date slot was dropped entirely").toContain(
      'data-testid="prior-setup-when"',
    );
    expect(html).toContain("Recorded ");
    expect(
      html,
      "a day was rendered on the SERVER, which is the hydration hazard itself",
    ).not.toMatch(
      /\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4}|[A-Z][a-z]{2} \d{1,2}, \d{4}/,
    );
  });

  it("and the two places render the SAME validated instant, so they cannot drift", () => {
    const src = readFileSync(
      nodePath.resolve(
        __dirname,
        "../..",
        "components/machines/machine-prior-setup.tsx",
      ),
      "utf8",
    )
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");
    expect(
      (
        src.match(
          /<FormattedDateTime iso=\{recordedIso\} format="date" \/>/g,
        ) ?? []
      ).length,
      "the heading and footer no longer render the same validated instant",
    ).toBe(2);
    expect(src, "the component formats an instant itself again").not.toMatch(
      /toLocale(Date|Time)?String/,
    );
  });

  it("an unreadable timestamp renders a phrase, not a crash", () => {
    expect(() => renderAt("not-a-date")).not.toThrow();
    expect(renderAt("not-a-date")).toContain("Recorded earlier");
  });
});

describe("previous treatment keeps the machine's own stages", () => {

  const stagedReading = (stageKey: string, value: number): RecordedReading =>
    ({
      ...reading({ recordedAt: "2026-10-16T10:00:00Z" }),
      profileId: "fixture:staged",
      profileVersion: 1,
      modeKey: "galvanic",
      stageKey,
      fieldKey: "duration",
      observationSource: null,
      value: { kind: "value", value },
    }) as RecordedReading;

  const html = () =>
    renderToStaticMarkup(
      createElement(MachinePriorSetup, {
        catalogue: [STAGED],
        readings: [stagedReading("slow", 3), stagedReading("snap", 40)],
      }),
    );

  it("names each stage the way the machine does", () => {
    const out = html();
    expect(out).toContain('data-testid="prior-setup-stage-slow"');
    expect(out).toContain('data-testid="prior-setup-stage-snap"');
    expect(out).toMatch(/Slow thermolysis/);
    expect(out).toMatch(/Snap/);
  });

  it("gives the two same-named fields DISTINCT ids", () => {
    const out = html();
    expect(out).toContain('data-testid="prior-setup-g1-slow-duration"');
    expect(out).toContain('data-testid="prior-setup-g1-snap-duration"');
  });

  it("CONTROL: an UNSTAGED profile renders exactly as before", () => {
    const out = renderToStaticMarkup(
      createElement(MachinePriorSetup, {
        catalogue: CAT,
        readings: [
          { ...reading({ recordedAt: "2026-10-16T10:00:00Z" }), observationSource: null } as RecordedReading,
        ],
      }),
    );
    expect(out).toContain('data-testid="prior-setup-g1-current"');
    expect(out).not.toMatch(/prior-setup-stage-/);
  });
});

const STAGED: MachineProfile = {
  profileId: "fixture:staged",
  version: 1,
  family: "Synthetic/Demo",
  manufacturer: "Fixture",
  model: "Staged",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  evidence: [
    {
      id: "fx",
      kind: "studio-device-photo",
      consultedOn: "2026-10-17",
      establishes: "Nothing about any real machine; it carries two stages that reuse a field key.",
    },
  ],
  openQuestions: [],
  modes: [
    {
      key: "galvanic",
      nativeLabel: "Blend",
      family: "blend",
      availability: "active",
      verification: "device-confirmed",
      evidence: ["fx"],
      fields: [],
      stages: [
        {
          key: "slow",
          nativeLabel: "Slow thermolysis",
          fields: [
            {
              key: "duration",
              nativeLabel: "Duration",
              quantity: "duration",
              unit: "s",
              decimals: 1,
              optional: false,
              expectedSource: "practitioner-entered",
              editable: true,
              verification: "device-confirmed",
              evidence: ["fx"],
            },
          ],
        },
        {
          key: "snap",
          nativeLabel: "Snap",
          fields: [
            {
              key: "duration",
              nativeLabel: "Duration",
              quantity: "duration",
              unit: "ms",
              decimals: 0,
              optional: false,
              expectedSource: "practitioner-entered",
              editable: true,
              verification: "device-confirmed",
              evidence: ["fx"],
            },
          ],
        },
      ],
    },
  ],
} as MachineProfile;

describe("recorded history keeps the machine's stages", () => {
  const stagedRecorded = (stageKey: string, value: number): RecordedReading =>
    ({
      ...reading({ recordedAt: "2026-10-16T10:00:00Z" }),
      profileId: "fixture:staged",
      profileVersion: 1,
      modeKey: "galvanic",
      stageKey,
      fieldKey: "duration",
      observationSource: null,
      value: { kind: "value", value },
    }) as RecordedReading;

  it("names each stage the way the machine does", () => {
    const html = renderToStaticMarkup(
      createElement(MachineRecordedSetups, {
        catalogue: [STAGED],
        readings: [stagedRecorded("slow", 3), stagedRecorded("snap", 40)],
      }),
    );
    expect(html).toContain('data-testid="recorded-stage-g1-slow"');
    expect(html).toContain('data-testid="recorded-stage-g1-snap"');
    expect(html).toMatch(/Slow thermolysis/);
    expect(html).toMatch(/Snap/);
  });

  it("CONTROL: an UNSTAGED capture renders exactly as it did before", () => {
    const html = renderToStaticMarkup(
      createElement(MachineRecordedSetups, {
        catalogue: CAT,
        readings: [
          { ...reading({ recordedAt: "2026-10-16T10:00:00Z" }), observationSource: null } as RecordedReading,
        ],
      }),
    );
    expect(html).toContain('data-testid="recorded-capture-g1-1"');
    expect(html).not.toMatch(/recorded-stage-/);
    expect(html).not.toMatch(/recorded-source-[a-z]+-/);
  });
});

describe("the change summary names which stage moved", () => {
  const stagedChange = (
    stageKey: string,
    revision: number,
    recordedAt: string,
    value: number,
  ): RecordedReading =>
    ({
      ...reading({ recordedAt, revision, captureId: `cap-${stageKey}-${revision}` }),
      profileId: "fixture:staged",
      profileVersion: 1,
      modeKey: "galvanic",
      stageKey,
      fieldKey: "duration",
      observationSource: null,
      value: { kind: "value", value },
    }) as RecordedReading;

  const html = () =>
    renderToStaticMarkup(
      createElement(MachineRecordedSetups, {
        catalogue: [STAGED],
        readings: [
          stagedChange("slow", 1, "2026-10-16T10:00:00Z", 3),
          stagedChange("snap", 1, "2026-10-16T10:00:00Z", 40),
          stagedChange("slow", 2, "2026-10-16T10:20:00Z", 5),
          stagedChange("snap", 2, "2026-10-16T10:20:00Z", 55),
        ],
      }),
    );

  it("renders BOTH changes, with distinct ids", () => {
    const out = html();
    expect(out).toContain('data-testid="recorded-change-g1-slow-duration"');
    expect(out).toContain('data-testid="recorded-change-g1-snap-duration"');
  });

  it("and each row carries the machine's own name for its stage", () => {
    const out = html();
    const row = (id: string) => {
      const from = out.indexOf(`data-testid="${id}"`);
      expect(from, `${id} did not render`).toBeGreaterThan(-1);
      return out.slice(from, out.indexOf("</li>", from));
    };
    expect(row("recorded-change-g1-slow-duration")).toMatch(/Slow thermolysis/);
    expect(row("recorded-change-g1-snap-duration")).toMatch(/Snap/);
  });

  it("so the two rows are not byte-identical, which is the whole defect", () => {
    const out = html();
    const text = (id: string) => {
      const from = out.indexOf(`data-testid="${id}"`);
      return out
        .slice(out.indexOf(">", from) + 1, out.indexOf("</li>", from))
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();
    };
    const a = text("recorded-change-g1-slow-duration");
    const b = text("recorded-change-g1-snap-duration");
    expect(a.length, "the row rendered empty, so this comparison is vacuous")
      .toBeGreaterThan(5);
    expect(
      a,
      "the two change rows read identically, so she cannot tell which component moved",
    ).not.toBe(b);
  });

  it("falls back to the stage KEY when the version is historical", () => {
    const out = renderToStaticMarkup(
      createElement(MachineRecordedSetups, {
        catalogue: [STAGED],
        readings: [
          { ...stagedChange("slow", 1, "2026-10-16T10:00:00Z", 3), profileVersion: 0 } as RecordedReading,
          { ...stagedChange("slow", 2, "2026-10-16T10:20:00Z", 5), profileVersion: 0 } as RecordedReading,
          { ...stagedChange("snap", 1, "2026-10-16T10:00:00Z", 40), profileVersion: 0 } as RecordedReading,
          { ...stagedChange("snap", 2, "2026-10-16T10:20:00Z", 55), profileVersion: 0 } as RecordedReading,
        ],
      }),
    );
    expect(out).toContain('data-testid="recorded-change-g1-slow-duration"');
    expect(out).toContain('data-testid="recorded-change-g1-snap-duration"');
    const rowText = (id: string) => {
      const from = out.indexOf(`data-testid="${id}"`);
      expect(from, `${id} did not render`).toBeGreaterThan(-1);
      return out
        .slice(out.indexOf(">", from) + 1, out.indexOf("</li>", from))
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim();
    };
    expect(rowText("recorded-change-g1-slow-duration")).toMatch(/\bslow\b/);
    expect(rowText("recorded-change-g1-snap-duration")).toMatch(/\bsnap\b/);
  });

  it("CONTROL: an UNSTAGED change keeps the id and shows no stage at all", () => {
    const out = renderToStaticMarkup(
      createElement(MachineRecordedSetups, {
        catalogue: CAT,
        readings: [
          reading({ captureId: "c1", revision: 1, recordedAt: "2026-10-14T14:00:00Z", value: 120 }),
          reading({ captureId: "c2", revision: 2, recordedAt: "2026-10-14T14:30:00Z", value: 150 }),
        ],
      }),
    );
    expect(out).toContain('data-testid="recorded-change-g1-current"');
    expect(out).not.toMatch(/recorded-change-g1-[a-z]+-current/);
    expect(out).not.toContain('data-testid="recorded-change-stage"');
  });
});

describe("no machine component formats an instant itself", () => {
  const LANE = "components/machines";

  const walk = (rel: string): string[] => {
    const abs = nodePath.resolve(__dirname, "../..", rel);
    const out: string[] = [];
    for (const e of readdirSync(abs, { withFileTypes: true })) {
      if (e.name === "node_modules" || e.name.startsWith(".")) continue;
      const next = `${rel}/${e.name}`;
      if (e.isDirectory()) out.push(...walk(next));
      else if (/\.tsx?$/.test(e.name)) out.push(next);
    }
    return out;
  };

  const code = (rel: string) =>
    readFileSync(nodePath.resolve(__dirname, "../..", rel), "utf8")
      .replace(/\/\/[^\n]*/g, "")
      .replace(/\/\*[\s\S]*?\*\//g, "");

  const BANNED = /toLocale(Date|Time)?String\s*\(/;

  it("ANTI-VACUITY: the walk finds files and the matcher sees the banned form", () => {
    const files = walk(LANE);
    expect(files.length, "the machine component tree walked to nothing").toBeGreaterThan(3);
    expect(BANNED.test('d.toLocaleDateString(undefined, {})')).toBe(true);
    expect(BANNED.test('d.toLocaleTimeString(undefined, {})')).toBe(true);
    expect(BANNED.test(code("components/machines/machine-prior-setup.tsx"))).toBe(
      false,
    );
  });

  it("not one of them calls toLocale*String", () => {
    const offenders = walk(LANE).filter((rel) => BANNED.test(code(rel)));
    expect(
      offenders,
      "a machine surface formats an instant with the runtime's own locale and timezone, which renders differently in Node and in the browser - and near midnight a different DAY",
    ).toEqual([]);
  });

  it("and the two that show a timestamp route it through FormattedDateTime", () => {
    for (const rel of [
      "components/machines/machine-prior-setup.tsx",
      "components/machines/machine-recorded-setups.tsx",
    ]) {
      expect(code(rel), `${rel} no longer renders instants at all`).toMatch(
        /<FormattedDateTime\s/,
      );
      expect(code(rel)).toMatch(
        /from "@\/components\/formatted-date-time"/,
      );
    }
  });
});
