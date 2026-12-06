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
          key: "current",
          nativeLabel: "Current",
          quantity: "current",
          unit: "µA",
          decimals: 0,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["p"],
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
          key: "duration",
          nativeLabel: "Time",
          quantity: "duration",
          unit: "s",
          decimals: 1,
          optional: false,
          expectedSource: "practitioner-entered",
          editable: true,
          verification: "device-confirmed",
          evidence: ["p"],
        },
        {
          key: "computed",
          nativeLabel: "Total",
          quantity: "energy-display",
          unit: "device-display",
          decimals: 0,
          optional: true,
          expectedSource: "device-computed",
          editable: false,
          verification: "device-confirmed",
          evidence: ["p"],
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

function render(props: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(createElement(MachineFirstSetupPanel, props));
}

describe("the panel with no identity yet", () => {
  const html = render();

  it("renders at all, and heads the block with the machine", () => {
    expect(html).toContain('data-testid="machine-first-panel"');
    expect(html).toContain("Machine");
  });

  it("says no verified machine is available, and why", () => {
    expect(html).toContain("No verified machine is available to select yet");
    expect(html).toContain(
      "does not yet know which practitioner and studio is charting",
    );
  });

  it("offers no machine to choose", () => {
    expect(html).not.toContain("Choose the machine you are working on");
  });
});

describe("the withheld-model catalogue is NOT in the treatment form", () => {
  const html = render({ scope: SCOPE, devices: [], catalogue: MACHINE_CATALOGUE });

  it("names no withheld model", () => {
    for (const name of ["Dectro", "Silhouet-Tone", "Permanence"]) {
      expect(html, `${name} is procurement detail, not charting`).not.toContain(name);
    }
  });

  it("carries no evidence reason or implementation status", () => {
    for (const phrase of [
      "Not yet selectable",
      "firmware",
      "operating-screen",
      "403",
      "historical records only",
    ]) {
      expect(html).not.toContain(phrase);
    }
  });

  it("says concisely that nothing is available, instead", () => {
    expect(html).toContain('data-testid="machine-select"');
    expect(html).toMatch(/no verified machine|not available|no machine/i);
  });

  it("keeps the detail available to a readiness surface", () => {
    const list = withheld(MACHINE_CATALOGUE);
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]!.reason.length).toBeGreaterThan(0);
  });
});

describe("real persistence status is stated in the UI", () => {
  const html = render();

  it("says the choice is not remembered", () => {
    expect(html).toContain('data-testid="machine-first-status"');
    expect(html).toContain("Remembered:");
    expect(html).toContain("lasts for this form only");
  });

  it("says nothing from the panel is recorded, and the fields below still are", () => {
    expect(html).toContain("Readings from this panel:");
    expect(html).toContain("none yet");
    expect(html).toContain("remain the record");
    expect(html).not.toContain("Machine and mode:");
  });

  it("never claims a saved selection", () => {
    expect(html.toLowerCase()).not.toContain("saved");
    expect(html.toLowerCase()).not.toContain("remembered for next time");
  });
});

describe("with a synthetic studio machine, selection is offered", () => {
  const html = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT });

  it("invites the machine-first choice", () => {
    expect(html).toContain('data-testid="machine-select"');
    expect(html).toContain("Choose the machine you are working on");
  });

  it("names the studio's own device and the exact model behind it", () => {
    expect(html).toContain("Room 9 unit");
    expect(html).toContain("Fixture Panel");
  });

  it("does not offer a device from another studio", () => {
    const other = render({
      scope: { studioId: "studio-elsewhere", practitionerId: "pract-synthetic" },
      devices: [DEVICE],
      catalogue: CAT,
    });
    expect(other).not.toContain("Room 9 unit");
    expect(other).toContain("has no registered machine on a reviewed profile");
  });
});

describe("once chosen, the panel shows that model's native fields", () => {
  const html = render({
    scope: SCOPE,
    devices: [DEVICE],
    initialDeviceId: "room-9",
    catalogue: CAT,
  });

  it("names the chosen device, model and mode", () => {
    expect(html).toContain("Room 9 unit");
    expect(html).toContain("Fixture Panel");
    expect(html).toContain("Galvanic");
  });

  it("shows the profile's provenance and the studio confirmation status (DEFAULT-PROFILES item 6)", () => {
    expect(html).toContain('data-testid="profile-provenance"');
    expect(html).toContain("Profile version 1");
    expect(html).toContain("Confirmed against this studio");
    expect(html).toContain('data-state="confirmed"');
  });

  it("offers a visible way to change machine - the dropdown itself", () => {
    expect(html).toContain('data-testid="machine-select"');
    expect(html).toContain('data-testid="machine-change"');
    expect(html, "no second picker beside the selector").not.toContain(
      'data-testid="machine-pills"',
    );
    expect(html).toContain("Choose machine");
  });

  it("renders the machine's own labels with their native units", () => {
    expect(html).toContain("Current");
    expect(html).toContain("(µA)");
    expect(html).toContain("Time");
    expect(html).toContain("(s)");
  });

  it("writes no unit for the machine's own display scale", () => {
    expect(html).toContain("Total");
    expect(html).not.toContain("(device-display)");
  });

  it("states the precision the record will preserve", () => {
    expect(html).toContain("whole numbers");
    expect(html).toContain("1 decimal place");
  });

  it("marks an optional, machine-computed field as both", () => {
    expect(html).toContain("optional");
    expect(html).toContain("shown by the machine");
  });

  it("shows a disputed bound as advisory text, not as a limit or an error", () => {
    expect(html).toContain("sources disagree");
    expect(html).toContain("Record what the machine shows");
    expect(html.toLowerCase()).not.toContain("maximum allowed");
    expect(html).not.toContain("role=\"alert\"");
  });

  it("does NOT render sixteen channel rows for a sixteen-channel machine", () => {
    for (const n of ["Channel 1", "Channel 16", "Channel 8"]) {
      expect(html, `${n} must not be a mandatory row`).not.toContain(n);
    }
  });
});

describe("the panel records nothing, structurally", () => {
  const chosen = render({
    scope: SCOPE,
    devices: [DEVICE],
    initialDeviceId: "room-9",
    catalogue: CAT,
  });

  it("collects no READING without somewhere to put it", () => {
    expect(chosen, "no reading input without a block").not.toContain(
      'data-testid="reading-',
    );
    for (const tag of ["<textarea"]) {
      expect(chosen, `${tag} would imply free-text capture here`).not.toContain(tag);
    }
  });

  it("carries no form element of its own", () => {
    expect(chosen).not.toContain("<form");
  });
});

describe("the connected wrapper makes NO request until asked", () => {
  const html = renderToStaticMarkup(createElement(MachineFirstSetupConnected, {
    clientId: "client-ana",
    sessionId: "session-1",
  }));

  it("renders a trigger, not the panel", () => {
    expect(html).toContain('data-testid="machine-first-trigger"');
    expect(html).toContain('data-testid="machine-first-open"');
    expect(html).not.toContain('data-testid="machine-first-panel"');
  });

  it("states machine-first as an explicit step", () => {
    expect(html).toContain("Record which machine you are working on");
    expect(html).toContain("Choose machine");
  });

  it("uses no effect, so nothing can fire on mount", () => {
    const src = readFileSync(
      nodePath.resolve(
        __dirname,
        "../../components/machines/machine-first-setup-connected.tsx",
      ),
      "utf8",
    );
    const code = src
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    expect((code.match(/useEffect\(/g) ?? []).length).toBe(3);
    const tokenEffect = code.slice(code.indexOf("const loadTokenRef"), code.indexOf("}, [multiplexLoadToken]);"));
    expect(tokenEffect).toContain("if (multiplexLoadToken === null) return;");
    expect(tokenEffect).toContain("ctx.multiplexRoute");
    const presenceEffect = code.slice(code.indexOf("const presenceRef"), code.indexOf("}, []);", code.indexOf("const presenceRef")));
    expect(presenceEffect).toContain("presenceRef.current?.(true)");
    expect(presenceEffect, "the presence effect makes no request").not.toMatch(/open\(|ensureContext|load\(/);
    expect(code).toMatch(/if \(hasSavedIdentity && state === "idle" && ctx === null\) void open\(\)/);
    expect(code).toContain("useCallback");
    const effect = code.slice(code.lastIndexOf("useEffect(", code.indexOf("}, [hasSavedIdentity]);")), code.indexOf("}, [hasSavedIdentity]);"));
    expect(effect, "the open-on-identity effect was not found").toContain("void open()");
    expect(effect, "the open-on-identity effect returns a cleanup").not.toMatch(/return\s*(\(\)|\w+)?\s*(=>|;|\()/);
    expect(code, "the wrapper reports a draft or hold to the host").not.toMatch(/onRevision(Draft|Unresolved)/);
  });

  it("sends no ownership of its own", () => {
    const src = readFileSync(
      nodePath.resolve(
        __dirname,
        "../../components/machines/machine-first-setup-connected.tsx",
      ),
      "utf8",
    );
    const code = src
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    expect(code).toMatch(
      /loadMachineSetupContext\(\{\s*clientId,\s*sessionId,\s*blockId\s*\}\)/,
    );
    expect(code).not.toMatch(/studioId/);
    expect(code).not.toMatch(/practitionerId/);
    expect(code).not.toMatch(/studioId:\s*["'`]/);
    expect(code).not.toMatch(/practitionerId:\s*["'`]/);
  });
});

describe("a real studio with no inventory says so, specifically", () => {
  const html = render({
    scope: SCOPE,
    devices: [],
    inventoryReason:
      "No machine inventory exists in the database yet, so no studio has a registered machine to choose.",
    persistence: NO_PERSISTENCE,
  });

  it("names the missing inventory rather than blaming the studio", () => {
    expect(html).toContain("No machine inventory exists in the database yet");
    expect(html).not.toContain("does not yet know which practitioner and studio is charting");
  });
});

describe("persisted behaviour and test-store behaviour render differently", () => {
  it("the real capability reports no, with the reason", () => {
    const html = render({ scope: SCOPE, persistence: NO_PERSISTENCE });
    expect(html).toContain('data-persistence="none"');
    expect(html).toContain("Remembered:");
    expect(html).toContain("lasts for this form only");
  });

  it("a TEST STORE is labelled as one and never as a database", () => {
    const html = render({ scope: SCOPE, persistence: TEST_STORE_PERSISTENCE });
    expect(html).toContain('data-persistence="test-store"');
    expect(html).toContain("test store only");
    expect(html).toContain("never reported to a practitioner");
  });

  it("neither rendering claims a saved selection", () => {
    for (const cap of [NO_PERSISTENCE, TEST_STORE_PERSISTENCE]) {
      const html = render({ scope: SCOPE, persistence: cap });
      expect(html.toLowerCase()).not.toContain("saved");
    }
  });
});

describe("historical values are untouched by anything here", () => {
  const actionsSrc = readFileSync(
    nodePath.resolve(
      __dirname,
      "../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
    ),
    "utf8",
  );
  const code = actionsSrc
    .split("\n")
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join("\n");

  it("the machine actions touch no clinical table", () => {
    for (const table of [
      "session_blocks",
      "electrolysis_entries",
      "laser_entries",
      "sessions",
      "clients",
    ]) {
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

  it("renders NO entry control until there is a block to record against", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      initialDeviceId: "room-9",
      catalogue: CAT,
    });
    expect(html).not.toContain('data-testid="reading-');
    for (const tag of ["<textarea", "<form"]) {
      expect(html).not.toContain(tag);
    }
    expect(html).toContain("Current");
    expect(html).toContain("(µA)");
    expect(html).toContain("whole numbers");
  });
});

describe("with a block to chart against, the entry surface appears", () => {
  const html = render({
    scope: SCOPE,
    devices: [DEVICE],
    initialDeviceId: "room-9",
    catalogue: CAT,
    blockId: "block-1",
    onRecord: async () => ({ ok: true }),
  });

  it("renders one input per native field, under the machine's own labels", () => {
    expect(html).toContain('data-testid="machine-reading-entry"');
    expect(html).toContain('data-testid="reading-current"');
    expect(html).toContain('data-testid="reading-duration"');
    expect(html).toContain("Current");
    expect(html).toContain("(µA)");
    expect(html).toContain("Time");
  });

  it("offers a save control", () => {
    expect(html).toContain('data-testid="machine-reading-save"');
    expect(html).toContain("Save these settings");
  });

  it("keeps a machine-computed field TRANSCRIBABLE, while still labelling it", () => {
    const tags = html.match(/<input[^>]*>/g) ?? [];
    const computed = tags.find((t) => t.includes('data-testid="reading-computed"'));
    expect(computed, "no input was rendered for the computed field").toBeTruthy();
    expect(computed, "a machine-derived reading must still be enterable").not.toContain(
      "disabled",
    );
    const current = tags.find((t) => t.includes('data-testid="reading-current"'));
    expect(current).not.toContain("disabled");
    expect(html).toContain('data-testid="field-machine-shown-computed"');
    expect(html).toContain("shown by the machine");
  });

  it("still shows the disputed bound as advisory, not as a limit", () => {
    expect(html).toContain("sources disagree");
    expect(html).not.toMatch(/max="400"/);
  });
});

describe("the next-visit retrieval renders the prior setup", () => {
  const html = render({
    scope: SCOPE,
    devices: [DEVICE],
    catalogue: CAT,
    priorSetup: [
      {
        blockId: "b1",
        profileId: "fixture:panel",
        profileVersion: 1,
        modeKey: "galvanic",
        groupKey: "g1",
        channels: [2],
        stageKey: null,
        fieldKey: "current",
        value: { kind: "value", value: 120 },
        nativeUnit: "µA",
        decimals: 0,
        recordedAt: "2026-09-20T15:04:00Z",
      },
    ],
  });

  it("names the machine, the mode, the value and its unit", () => {
    expect(html).toContain('data-testid="machine-prior-setup"');
    expect(html).toContain("Previous treatment");
    expect(html, "the old label must not linger").not.toContain(
      "Last recorded setup",
    );
    expect(html).toContain("Fixture Panel");
    expect(html).toContain("Galvanic");
    expect(html).toContain("120");
    expect(html).toContain("µA");
  });

  it("shows the channel association that was recorded", () => {
    expect(html).toContain("Channels 2");
  });

  it("does NOT relabel a setup recorded against an older contract version", () => {
    const old = render({
      scope: SCOPE,
      catalogue: CAT,
      priorSetup: [
        {
          blockId: "b1",
          profileId: "fixture:panel",
          profileVersion: 99,
          modeKey: "galvanic",
          groupKey: "g1",
          channels: [],
          stageKey: null,
          fieldKey: "current",
          value: { kind: "value", value: 120 },
          nativeUnit: "µA",
          decimals: 0,
          recordedAt: "2026-09-20T15:04:00Z",
        },
      ],
    });
    expect(old).toContain("current");
    expect(old).toContain("field contract has changed");
  });

  it("renders nothing at all when there is no history", () => {
    const none = render({ scope: SCOPE, catalogue: CAT, priorSetup: [] });
    expect(none).not.toContain('data-testid="machine-prior-setup"');
  });
});

describe("an obsolete setup is rendered from the RECORDING, never from today's catalogue", () => {
  const reading = (over: Record<string, unknown> = {}) => ({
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

  const unitOf = (html: string): string | null => {
    const prior = html.slice(html.indexOf('data-testid="machine-prior-setup"'));
    const m = /120<\/span>(?:<!--[^>]*-->)?<span[^>]*>([^<]*)<\/span>/.exec(prior);
    return m ? m[1]! : null;
  };

  it("CONTROL: the unit is read from the history block, not from the page", () => {
    const none = render({ scope: SCOPE, catalogue: CAT, priorSetup: [] });
    expect(unitOf(none)).toBeNull();
  });

  it("a CURRENT-version setup shows the recorded unit", () => {
    const html = render({ scope: SCOPE, catalogue: CAT, priorSetup: [reading()] });
    expect(unitOf(html)).toBe("µA");
  });

  it("an OLDER contract version still shows the recorded unit", () => {
    const html = render({
      scope: SCOPE,
      catalogue: CAT,
      priorSetup: [reading({ profileVersion: 99 })],
    });
    expect(html).toContain("field contract has changed");
    expect(unitOf(html), "a bare 120 is the defect").toBe("µA");
    expect(html).toContain("current");
  });

  it("a profile REMOVED from the catalogue still shows the recorded unit", () => {
    const html = render({
      scope: SCOPE,
      catalogue: CAT,
      priorSetup: [reading({ profileId: "fixture:withdrawn" })],
    });
    expect(unitOf(html)).toBe("µA");
    expect(html, "the profile id stands in for a name it no longer has").toContain(
      "fixture:withdrawn",
    );
  });

  it("the unit comes from the READING even when the catalogue would say otherwise", () => {
    const html = render({
      scope: SCOPE,
      catalogue: CAT,
      priorSetup: [reading({ nativeUnit: "mA" })],
    });
    expect(unitOf(html), "the catalogue says µA; the reading says mA").toBe("mA");
  });

  it("the recorded PRECISION is preserved too, not re-derived", () => {
    const html = render({
      scope: SCOPE,
      catalogue: CAT,
      priorSetup: [
        reading({ fieldKey: "duration", value: { kind: "value", value: 300.5 }, decimals: 1, nativeUnit: "s" }),
      ],
    });
    const prior = html.slice(html.indexOf('data-testid="machine-prior-setup"'));
    expect(prior).toContain("300.5");
  });
});

describe("a stored machine that cannot be used says so", () => {
  const WHY =
    "Room 1 demo was taken out of service. Choose a replacement — nothing is selected for you.";
  const html = render({
    scope: SCOPE,
    devices: [DEVICE],
    catalogue: CAT,
    persistence: DATABASE_PERSISTENCE,
    unavailableSelection: { deviceId: "device-gone", reason: WHY },
  });

  it("states the reason", () => {
    expect(html).toContain('data-testid="machine-selection-not-remembered"');
    expect(html).toContain("taken out of service");
  });

  it("shows NOTHING as chosen, because nothing may be charted on it", () => {
    expect(html).not.toContain('data-testid="machine-chosen"');
  });

  it("still offers the picker, so a replacement can be chosen", () => {
    expect(html).toContain('data-testid="machine-select"');
    expect(html).toContain(`value="${DEVICE.deviceId}"`);
  });

  it("does not claim nothing is remembered, because something is", () => {
    const status = html.slice(html.indexOf('data-testid="machine-first-status"'));
    expect(status).not.toContain("nothing yet");
  });

  it("CONTROL: without it, the panel neither explains nor warns", () => {
    const plain = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      persistence: DATABASE_PERSISTENCE,
    });
    expect(plain).not.toContain('data-testid="machine-selection-not-remembered"');
    expect(plain).toContain("nothing yet");
  });
});

describe("next-visit guidance names the unit, not just the model", () => {
  const reading = (over: Record<string, unknown> = {}) => ({
    blockId: "b1",
    deviceId: DEVICE.deviceId,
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

  it("shows the studio's own name for the recorded unit", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      priorSetup: [reading()],
      unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
    });
    expect(html).toContain('data-testid="prior-setup-unit"');
    const prior = html.slice(html.indexOf('data-testid="machine-prior-setup"'));
    expect(prior).toContain("Room 9 unit");
    expect(prior).toContain("Fixture Panel");
  });

  it("CONTROL: with no name resolved, the model stands alone", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      priorSetup: [reading()],
    });
    const prior = html.slice(html.indexOf('data-testid="machine-prior-setup"'));
    expect(prior).not.toContain('data-testid="prior-setup-unit"');
    expect(prior).toContain("Fixture Panel");
  });

  it("NEVER renders a bare unit id, which is noise to a practitioner", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      priorSetup: [reading({ deviceId: "device-no-longer-listed" })],
      unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
    });
    const prior = html.slice(html.indexOf('data-testid="machine-prior-setup"'));
    expect(prior).not.toContain("device-no-longer-listed");
    expect(prior).toContain("Fixture Panel");
  });

  it("a name resolved for a RETIRED unit renders like any other", () => {
    const html = render({
      scope: SCOPE,
      devices: [], // retired units are absent from the picker, as in production
      catalogue: CAT,
      priorSetup: [reading()],
      unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
    });
    const prior = html.slice(html.indexOf('data-testid="machine-prior-setup"'));
    expect(prior).toContain("Room 9 unit");
  });
});

describe("the connected wrapper forwards the whole context", () => {
  const stripComments = (text: string): string =>
    text
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");

  const CONNECTED = stripComments(
    readFileSync(
      nodePath.resolve(
        __dirname,
        "../../components/machines/machine-first-setup-connected.tsx",
      ),
      "utf8",
    ),
  );

  const ACTIONS = readFileSync(
    nodePath.resolve(
      __dirname,
      "../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
    ),
    "utf8",
  );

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

  it("finds the context's fields, so the assertion below is not vacuous", () => {
    const fields = contextFields();
    expect(fields.length).toBeGreaterThanOrEqual(8);
    expect(fields).toContain("priorSetup");
    expect(fields).toContain("unitNames");
    expect(fields).toContain("recordedSetup");
    expect(fields).toContain("persistence");
  });

  it("forwards every one of them", () => {
    const missing = contextFields().filter(
      (f) => !new RegExp(`ctx\\.${f}\\b`).test(CONNECTED),
    );
    expect(
      missing,
      `MachineSetupContext fields the wrapper never reads: ${missing.join(", ")}. ` +
        "A field the loader resolves but the wrapper drops makes the feature " +
        "inert in the real route while direct-render tests still pass.",
    ).toEqual([]);
  });
});

describe("choosing the mode on a multi-mode machine", () => {
  const TWO_MODE: MachineProfile = {
    ...SYNTHETIC,
    profileId: "fixture:two-mode",
    modes: [
      SYNTHETIC.modes[0]!,
      {
        ...SYNTHETIC.modes[0]!,
        key: "blend",
        nativeLabel: "Blend",
        fields: [
          {
            ...SYNTHETIC.modes[0]!.fields[0]!,
            key: "blend_current",
            nativeLabel: "Blend current",
          },
        ],
      },
    ],
  };
  const TWO_MODE_CAT = [TWO_MODE];
  const DEV: StudioDevice = { ...DEVICE, profileId: "fixture:two-mode" };

  it("offers a picker when the machine has more than one active mode", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEV],
      catalogue: TWO_MODE_CAT,
      initialDeviceId: DEV.deviceId,
    });
    expect(html).toContain('data-testid="machine-mode-picker"');
    expect(html).toContain('data-testid="machine-mode-galvanic"');
    expect(html).toContain('data-testid="machine-mode-blend"');
  });

  it("CONTROL: offers NO picker when there is only one mode to choose", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      initialDeviceId: DEVICE.deviceId,
    });
    expect(html).not.toContain('data-testid="machine-mode-picker"');
  });

  it("honours the REMEMBERED mode rather than the profile's first", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEV],
      catalogue: TWO_MODE_CAT,
      initialDeviceId: DEV.deviceId,
      initialModeKey: "blend",
      blockId: "block-1",
    });
    expect(html).toContain("Blend current");
    expect(html).toContain('aria-pressed="true"');
  });

  it("does NOT fall back to the first mode when the recorded one is not this machine's", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEV],
      catalogue: TWO_MODE_CAT,
      initialDeviceId: DEV.deviceId,
      initialModeKey: "a-mode-from-another-profile",
      blockId: "block-1",
    });
    expect(html).toContain('data-testid="machine-chosen"');
    expect(html).toContain('data-testid="machine-mode-unresolved"');
    expect(html, "no mode's fields may be shown for a key the unit lacks").not.toContain("Blend current");
    expect(html).not.toContain("Current");
  });
});

describe("the mode picker is built from the device, not the model", () => {
  const GATED: MachineProfile = {
    ...SYNTHETIC,
    profileId: "fixture:gated",
    modes: [
      SYNTHETIC.modes[0]!,
      {
        ...SYNTHETIC.modes[0]!,
        key: "adjunct",
        nativeLabel: "Adjunct",
        requiresInstalledOption: "adjunct-head",
        fields: [
          { ...SYNTHETIC.modes[0]!.fields[0]!, key: "current", nativeLabel: "Adjunct current" },
        ],
      },
    ],
  };
  const CAT_GATED = [GATED];
  const base: StudioDevice = { ...DEVICE, profileId: "fixture:gated" };
  const without: StudioDevice = { ...base, installedOptions: [] };
  const withOption: StudioDevice = { ...base, installedOptions: ["adjunct-head"] };

  it("does NOT offer a mode whose option this unit lacks", () => {
    const html = render({
      scope: SCOPE,
      devices: [without],
      catalogue: CAT_GATED,
      initialDeviceId: without.deviceId,
    });
    expect(html).not.toContain('data-testid="machine-mode-adjunct"');
    expect(html).not.toContain('data-testid="machine-mode-picker"');
  });

  it("DOES offer it once the unit reports the option", () => {
    const html = render({
      scope: SCOPE,
      devices: [withOption],
      catalogue: CAT_GATED,
      initialDeviceId: withOption.deviceId,
    });
    expect(html).toContain('data-testid="machine-mode-picker"');
    expect(html).toContain('data-testid="machine-mode-adjunct"');
  });

  it("does not SELECT an unsupported mode even when it is remembered", () => {
    const html = render({
      scope: SCOPE,
      devices: [without],
      catalogue: CAT_GATED,
      initialDeviceId: without.deviceId,
      initialModeKey: "adjunct",
      blockId: "block-1",
    });
    expect(html).toContain('data-testid="machine-chosen"');
    expect(html).not.toContain("Adjunct current");
  });
});

describe("mode and device controls meet DESIGN.md's interaction floor", () => {
  const TWO: MachineProfile = {
    ...SYNTHETIC,
    profileId: "fixture:floor",
    modes: [
      SYNTHETIC.modes[0]!,
      { ...SYNTHETIC.modes[0]!, key: "second", nativeLabel: "Second" },
    ],
  };
  const DEV: StudioDevice = { ...DEVICE, profileId: "fixture:floor" };
  const chosenHtml = render({
    scope: SCOPE,
    devices: [DEV],
    catalogue: [TWO],
    initialDeviceId: DEV.deviceId,
  });
  const pickingHtml = render({ scope: SCOPE, devices: [DEV], catalogue: [TWO] });

  const tagFrom = (html: string, testid: string): string => {
    const tags = html.match(/<button[^>]*>/g) ?? [];
    const found = tags.find((t) => t.includes(`data-testid="${testid}"`));
    expect(found, `no button rendered for ${testid}`).toBeTruthy();
    return found!;
  };
  const tagFor = (testid: string): string => tagFrom(chosenHtml, testid);

  it("the mode control carries the 44px floor", () => {
    expect(tagFor("machine-mode-second")).toContain("min-h-[44px]");
  });

  it("and relaxes only behind the explicit pointer-fine opt-in", () => {
    expect(tagFor("machine-mode-second")).toContain("pointer-fine:min-h-8");
  });

  it("the DEVICE control carries it too - now as the dropdown", () => {
    const tag = (pickingHtml.match(/<select[^>]*>/g) ?? []).find((t) =>
      t.includes('data-testid="machine-select"'),
    );
    expect(tag, "no machine dropdown was rendered").toBeTruthy();
    expect(tag).toContain("min-h-[44px]");
    expect(tag).toContain("text-base");
  });

  it("the shared focus treatment comes with them", () => {
    expect(tagFor("machine-mode-second")).toContain("focus-visible:");
  });
});

describe("setting groups in the entry surface", () => {
  const withChannels = (over: Record<string, unknown> = {}): MachineProfile => ({
    ...SYNTHETIC,
    profileId: "fixture:chan",
    channels: {
      count: 4,
      nativeLabel: "Channel",
      associationRequired: false,
      supportsDistinctSettingGroups: true,
      verification: "device-confirmed",
      evidence: ["p"],
      ...over,
    },
  });
  const dev = (profileId: string): StudioDevice => ({ ...DEVICE, profileId });

  const entry = (profile: MachineProfile) =>
    render({
      scope: SCOPE,
      devices: [dev(profile.profileId)],
      initialDeviceId: DEVICE.deviceId,
      catalogue: [profile],
      blockId: "block-1",
      onRecord: async () => ({ ok: true }),
    });

  it("offers the contract's channel identities, and only those", () => {
    const html = entry(withChannels());
    for (const c of [1, 2, 3, 4]) {
      expect(html).toContain(`data-testid="setting-group-g1-channel-${c}"`);
    }
    expect(html, "channel 5 does not exist on this model").not.toContain(
      'data-testid="setting-group-g1-channel-5"',
    );
  });

  it("offers Add setting group when the model says probes can differ", () => {
    expect(entry(withChannels())).toContain('data-testid="setting-group-add"');
  });

  it("does NOT offer it when the model has channels but no distinct groups", () => {
    const html = entry(withChannels({ supportsDistinctSettingGroups: false }));
    expect(html).not.toContain('data-testid="setting-group-add"');
    expect(html).toContain('data-testid="setting-group-g1-channel-1"');
  });

  it("offers neither for a model with no channel structure", () => {
    const html = entry({ ...SYNTHETIC, profileId: "fixture:nochan", channels: undefined });
    expect(html).not.toContain('data-testid="setting-group-add"');
    expect(html).not.toContain("channel-1");
  });

  it("KEEPS THE SIMPLE PATH for a model with no channels", () => {
    const html = entry({ ...SYNTHETIC, profileId: "fixture:nochan2", channels: undefined });
    expect(html).toContain('data-testid="reading-current"');
    expect(html).not.toContain('data-testid="reading-g1-current"');
    expect(html, "no group heading for a single group").not.toContain(
      "Setting group 1",
    );
  });

  it("says an unassociated group records NO association, not every probe", () => {
    const html = entry(withChannels());
    expect(html).toContain('data-testid="setting-group-g1-no-channels"');
    expect(html).toContain("not as every");
  });

  it("the channel controls carry the shared touch floor", () => {
    const html = entry(withChannels());
    const tags = html.match(/<button[^>]*>/g) ?? [];
    const chan = tags.find((t) =>
      t.includes('data-testid="setting-group-g1-channel-2"'),
    );
    expect(chan).toBeTruthy();
    expect(chan).toContain("min-h-[44px]");
  });

  it("the reading input carries it too, and does not shrink its type", () => {
    const html = entry(withChannels());
    const inputs = html.match(/<input[^>]*>/g) ?? [];
    const current = inputs.find((t) => t.includes('data-testid="reading-current"'));
    expect(current).toBeTruthy();
    expect(current).toContain("min-h-[44px]");
    expect(current).toContain("text-base");
  });
});

describe("the machine dropdown", () => {
  const SECOND: StudioDevice = {
    ...DEVICE,
    deviceId: "room-3",
    displayName: "Room 3 unit",
  };

  it("is ALWAYS VISIBLE, with nothing chosen and with something chosen", () => {
    const empty = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT });
    const picked = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      initialDeviceId: DEVICE.deviceId,
    });
    expect(empty).toContain('data-testid="machine-select"');
    expect(picked).toContain('data-testid="machine-select"');
  });

  it("is LABELLED, not a bare control", () => {
    const html = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT });
    expect(html).toContain("Machine");
  });

  it("names the UNIT first and the model second", () => {
    const html = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT });
    const select = html.slice(html.indexOf('data-testid="machine-select"'));
    const option = select.slice(select.indexOf("<option value=\"room-9\""));
    const text = option.slice(0, option.indexOf("</option>"));
    expect(text).toContain("Room 9 unit");
    expect(text).toContain("Fixture Panel");
    expect(
      text.indexOf("Room 9 unit"),
      "the unit name comes first",
    ).toBeLessThan(text.indexOf("Fixture Panel"));
  });

  it("lists every usable unit, so a studio with two can choose", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE, SECOND],
      catalogue: CAT,
    });
    expect(html).toContain('value="room-9"');
    expect(html).toContain('value="room-3"');
  });

  it("EXCLUDES a retired unit, which selectableDevices already filters", () => {
    const retired: StudioDevice = { ...SECOND, retiredAt: "2026-10-01T00:00:00Z" };
    const html = render({
      scope: SCOPE,
      devices: [DEVICE, retired],
      catalogue: CAT,
    });
    expect(html).toContain('value="room-9"');
    expect(html, "a retired unit must not be offered").not.toContain('value="room-3"');
  });

  it("initialises from the REMEMBERED unit when it is still usable", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE, SECOND],
      catalogue: CAT,
      initialDeviceId: SECOND.deviceId,
    });
    const select = html.slice(
      html.indexOf('data-testid="machine-select"') - 400,
      html.indexOf("</select>"),
    );
    expect(select).toMatch(/room-3/);
  });

  it("offers the explicit empty state, which is also how a choice is cleared", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      initialDeviceId: DEVICE.deviceId,
    });
    expect(html).toContain('<option value="">');
    expect(html).toContain("Choose machine");
  });

  it("is DISABLED with a reason when the studio has nothing usable", () => {
    const html = render({
      scope: SCOPE,
      devices: [],
      catalogue: CAT,
      inventoryReason: "This studio has no machine registered yet.",
    });
    expect(html).toContain("disabled");
    expect(html).toContain("no machine registered yet");
  });

  it("says the rollout could not be read beside the choices, even when the studio HAS another selectable machine", () => {
    const MSG = "We could not check whether this is available right now. Please try again in a moment.";
    const withUnit = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT, rolloutNotice: MSG });
    expect(withUnit).toContain('data-testid="machine-rollout-unavailable"');
    expect(withUnit).toContain("We could not check whether this is available");
    expect(render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT })).not.toContain("machine-rollout-unavailable");
  });

  it("a restored selection naming a unit that is NOT listed (the rollout is Off and the unit left the list) renders cleanly: no crash, no ghost option, nothing chosen", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      restoredSelection: { deviceId: "unit-not-listed", modeKey: "multiplex" },
    });
    expect(html).toContain('data-testid="machine-select"');
    expect(html).not.toContain("unit-not-listed");
    expect(html).not.toContain("no longer available");
    expect(html).toContain("Choose machine");
    expect(html).toContain(DEVICE.displayName);
    expect(html).not.toContain("machine-mode");
  });

  it("with NOTHING selectable the reason shows once and the separate notice is absent", () => {
    const MSG = "We could not check whether this is available right now. Please try again in a moment.";
    const html = render({ scope: SCOPE, devices: [], catalogue: CAT, inventoryReason: MSG, rolloutNotice: MSG });
    expect(html.split("We could not check whether this is available").length - 1).toBe(2);
    expect(html).not.toContain("machine-rollout-unavailable");
  });

  it("uses the SHARED control classes, so the touch floor is not re-derived", () => {
    const html = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT });
    const tag = (html.match(/<select[^>]*>/g) ?? []).find((t) =>
      t.includes('data-testid="machine-select"'),
    );
    expect(tag).toBeTruthy();
    expect(tag).toContain("min-h-[44px]");
    expect(tag).toContain("text-base");
    expect(tag).toContain("focus-visible:");
  });

  it("renders no dropdown at all without identity, rather than an empty one", () => {
    const html = render({ devices: [DEVICE], catalogue: CAT });
    expect(html).not.toContain('data-testid="machine-select"');
  });
});

describe("the Previous treatment reference", () => {
  const prior = [
    {
      blockId: "b1",
      deviceId: DEVICE.deviceId,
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
    },
  ];

  const html = render({
    scope: SCOPE,
    devices: [DEVICE],
    catalogue: CAT,
    priorSetup: prior,
    unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
  });

  it("is labelled as PREVIOUS, not as a current reading", () => {
    expect(html).toContain("Previous treatment");
  });

  it("says in words that these are not today's entries", () => {
    expect(html).toContain('data-testid="prior-setup-reference-note"');
    expect(html).toMatch(/not today/);
    expect(html).toMatch(/s entries/);
    expect(html).toMatch(/reference only/i);
  });

  it("is DATED, so it cannot be mistaken for this visit", () => {
    expect(html).toContain('data-testid="prior-setup-when"');
    expect(
      html,
      "a year was rendered on the SERVER, which is the hydration hazard",
    ).not.toMatch(/\b20\d{2}\b/);
  });

  it("shows the DATE only, not a time of day", () => {
    const when = html.slice(html.indexOf('data-testid="prior-setup-when"'));
    const text = when.slice(when.indexOf(">") + 1, when.indexOf("</span>"));
    expect(text).not.toMatch(/\d{1,2}:\d{2}/);
    const src = readFileSync(
      nodePath.resolve(__dirname, "../..", "components/machines/machine-prior-setup.tsx"),
      "utf8",
    );
    expect(
      src,
      "the prior-setup instant is no longer rendered as a DATE",
    ).toMatch(/<FormattedDateTime iso=\{recordedIso\} format="date" \/>/);
    expect(src, "a clock format crept into the prior-setup panel").not.toMatch(
      /format="(time|datetime)"/,
    );
  });

  it("does NOT pre-fill today's entry fields from it", () => {
    const withEntry = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      initialDeviceId: DEVICE.deviceId,
      blockId: "block-1",
      onRecord: async () => ({ ok: true }),
      priorSetup: prior,
      unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
    });
    const input = (withEntry.match(/<input[^>]*>/g) ?? []).find((t) =>
      t.includes('data-testid="reading-current"'),
    );
    expect(input, "no entry input was rendered").toBeTruthy();
    expect(input, "today's field must start empty").toMatch(/value=""|(?!.*value=)/);
    expect(input, "the previous 120 must not be pre-filled").not.toContain(
      'value="120"',
    );
  });

  it("renders nothing at all when there is no history", () => {
    const none = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT });
    expect(none).not.toContain('data-testid="machine-prior-setup"');
    expect(none).not.toContain("Previous treatment");
  });
});

describe("the panel shows what is already recorded on this block", () => {
  const recorded = [
    {
      blockId: "block-1",
      captureId: "cap-1",
      revision: 1,
      deviceId: DEVICE.deviceId,
      profileId: "fixture:panel",
      profileVersion: 1,
      modeKey: "galvanic",
      groupKey: "g1",
      channels: [],
      stageKey: null,
      fieldKey: "current",
      value: { kind: "value" as const, value: 120 },
      nativeUnit: "µA",
      decimals: 0,
      recordedAt: "2026-10-14T14:00:00Z",
    },
  ];

  it("renders the recorded surface when there is something recorded", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      recordedSetup: recorded,
      unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
    });
    expect(html).toContain('data-testid="machine-recorded-setups"');
    expect(html).toContain("Recorded this treatment");
  });

  it("renders NOTHING of it when nothing is recorded", () => {
    const html = render({ scope: SCOPE, devices: [DEVICE], catalogue: CAT });
    expect(html).not.toContain('data-testid="machine-recorded-setups"');
    expect(html).not.toContain("Recorded this treatment");
  });

  it("puts TODAY'S RECORD ABOVE last visit's reference", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      recordedSetup: recorded,
      priorSetup: recorded.map((r) => ({ ...r, blockId: "older-block" })),
      unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
    });
    const recordedAt = html.indexOf('data-testid="machine-recorded-setups"');
    const priorAt = html.indexOf('data-testid="machine-prior-setup"');
    expect(recordedAt).toBeGreaterThan(-1);
    expect(priorAt).toBeGreaterThan(-1);
    expect(recordedAt, "today's record must come first").toBeLessThan(priorAt);
  });

  it("names the recorded unit from the SAME map that names the prior one", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      recordedSetup: recorded,
      unitNames: { [DEVICE.deviceId]: "Room 9 unit" },
    });
    const section = html.slice(
      html.indexOf('data-testid="machine-recorded-setups"'),
    );
    expect(section).toContain("Room 9 unit");
  });
});

describe("the unit used at the last visit is offered, not selected", () => {
  const base = {
    scope: SCOPE,
    devices: [DEVICE],
    catalogue: CAT,
    persistence: DATABASE_PERSISTENCE,
  };
  const OFFER = { deviceId: DEVICE.deviceId, displayName: DEVICE.displayName };

  it("shows the offer and a button, with nothing chosen", () => {
    const html = render({ ...base, suggestedMachine: OFFER });
    expect(html).toContain('data-testid="machine-suggestion"');
    expect(html).toContain("Last used for this client: Room 9 unit");
    expect(html).toContain('data-testid="machine-suggestion-use"');
    expect(html).not.toContain('data-testid="machine-chosen"');
  });

  it("is hidden once a machine is chosen", () => {
    const html = render({ ...base, suggestedMachine: OFFER, initialDeviceId: DEVICE.deviceId });
    expect(html).not.toContain('data-testid="machine-suggestion"');
  });

  it("is hidden beside an unusable stored machine", () => {
    const html = render({
      ...base,
      suggestedMachine: OFFER,
      unavailableSelection: { deviceId: "device-gone", reason: "taken out of service" },
    });
    expect(html).not.toContain('data-testid="machine-suggestion"');
  });

  it("is hidden when the picker would not list that unit", () => {
    const html = render({
      ...base,
      suggestedMachine: { deviceId: "not-listed", displayName: "Ghost" },
    });
    expect(html).not.toContain('data-testid="machine-suggestion"');
  });

  it("CONTROL: without an offer nothing is shown", () => {
    expect(render(base)).not.toContain('data-testid="machine-suggestion"');
  });
});

describe("a reopened visit restores its last saved machine", () => {
  const OTHER: StudioDevice = { ...DEVICE, deviceId: "room-2", displayName: "Room 2 unit" };
  const base = {
    scope: SCOPE,
    devices: [DEVICE, OTHER],
    catalogue: CAT,
    persistence: DATABASE_PERSISTENCE,
  };

  it("selects the restored unit over the practitioner's remembered one", () => {
    const html = render({
      ...base,
      initialDeviceId: "room-2",
      restoredSelection: { deviceId: "room-9", modeKey: "galvanic" },
    });
    expect(html).toContain('data-testid="machine-chosen"');
    expect(html).toContain("Room 9 unit");
    expect(html).toMatch(/<option value="room-9" selected/);
  });

  it("does not claim the restored unit is what is remembered", () => {
    const html = render({
      ...base,
      initialDeviceId: "room-2",
      restoredSelection: { deviceId: "room-9", modeKey: "galvanic" },
    });
    const status = html.slice(html.indexOf('data-testid="machine-first-status"'));
    expect(status).not.toContain("Room 9 unit");
  });

  it("CONTROL: without a restored selection the remembered unit applies", () => {
    const html = render({ ...base, initialDeviceId: "room-2" });
    expect(html).toMatch(/<option value="room-2" selected/);
    expect(html).not.toMatch(/<option value="room-9" selected/);
  });
});

describe("the owner hint says what to send for an unlisted model", () => {
  const owner = renderToStaticMarkup(
    createElement(MachineFirstSetupPanel, {
      scope: SCOPE,
      devices: [],
      catalogue: CAT,
      canManageMachines: true,
    } as never),
  );
  const staff = renderToStaticMarkup(
    createElement(MachineFirstSetupPanel, {
      scope: SCOPE,
      devices: [],
      catalogue: CAT,
    } as never),
  );

  it("lists every input the sheet asks for, and keeps the reviewed-only truth", () => {
    expect(owner).toContain('data-testid="machine-owner-hint"');
    for (const need of [
      "manufacturer",
      "exact model",
      "variant",
      "label on your unit",
      "modes",
      "field names and units",
      "manual page or a photo",
    ]) {
      expect(owner, need).toContain(need);
    }
    expect(owner).toContain("only models that have passed their evidence review");
  });

  it("asks for no client details, and says so", () => {
    expect(owner).toContain("Never include client details");
    expect(owner).toContain("no client on screen");
  });

  it("says sending starts a review and does not add the model", () => {
    expect(owner).toContain("starts a review; it does not add the model");
  });

  it("renders EXACTLY the shared owner-input wording after the ownership sentence", () => {
    const inner = owner.match(/data-testid="machine-owner-hint"[^>]*>([\s\S]*?)<\/p>/);
    expect(inner, "the owner hint is not rendered").toBeTruthy();
    const text = inner![1]!.replace(/<!--.*?-->/g, "").replace(/\s+/g, " ").trim();
    expect(text).toBe(`You own this studio, so you can register its machines. ${OWNER_INPUT_REQUEST}`);
  });

  it("is shown to the owner only", () => {
    expect(staff).not.toContain("machine-owner-hint");
  });
});

describe("a recorded mode the unit does not offer is never shown as another mode", () => {
  const base = { scope: SCOPE, devices: [DEVICE], catalogue: CAT, persistence: DATABASE_PERSISTENCE };

  it("shows the unresolved state and no mode's fields", () => {
    const html = render({ ...base, initialDeviceId: "room-9", restoredSelection: { deviceId: "room-9", modeKey: "not-a-mode" } });
    expect(html).toContain('data-testid="machine-mode-unresolved"');
    expect(html).toContain("Recorded mode not available on this machine");
    expect(html, "F3: the copy claims nothing about the record").not.toContain("nothing has been changed");
    expect(html).toContain('data-testid="machine-mode-picker"');
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="machine-mode-galvanic"|data-testid="machine-mode-galvanic"[^>]*aria-pressed="false"/);
    expect(html).not.toContain("machine-reading-entry");
  });

  it("CONTROL: an offered key resolves normally, with no unresolved notice", () => {
    const html = render({ ...base, initialDeviceId: "room-9", restoredSelection: { deviceId: "room-9", modeKey: "galvanic" } });
    expect(html).not.toContain("machine-mode-unresolved");
    expect(html).toContain("Galvanic");
  });
});
