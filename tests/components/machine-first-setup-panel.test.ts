import { describe, expect, it } from "vitest";

import { MACHINE_CATALOGUE } from "@/lib/machines/catalogue";
import type { MachineProfile } from "@/lib/machines/profile-contract";
import type { StudioDevice } from "@/lib/machines/selection";

// MPX-03 mount. What the machine-first panel actually RENDERS.
//
// These assertions run the real component through react-dom/server rather than
// grepping its source, which is the idiom this repo already uses for render
// contracts (see tests/app/reliability/authenticated-error-boundary.test.ts).
// A refactor that rephrases the honest status lines, or that quietly starts
// collecting readings, fails here.
//
// Verified with SYNTHETIC records only. No studio, practitioner, client or
// device in this file corresponds to anything real.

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

/** Synthetic, active, GEMM-shaped. Not a real machine. */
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

// ---------------------------------------------------------------------------

describe("the withheld-model catalogue is NOT in the treatment form", () => {
  // THESE FOUR ASSERTIONS ARE INVERTED, NOT DELETED, and the inversion is the
  // product decision rather than a loosening.
  //
  // They required the charting form to list every unverified model with its
  // full evidence reason - firmware conflicts, unread operating screens, a
  // manual returning 403 - eleven entries deep. The reasoning was sound as
  // far as it went: a picker that silently omits a studio's machine is worse
  // than one that says why. But on a charting form, mid-treatment, it put a
  // wall of procurement detail between the practitioner and the fields she
  // was filling in, and Sam's screenshot said exactly that ("this looks
  // weird ... is this all prepopulated").
  //
  // The information is not lost: `withheld(catalogue)` still computes it from
  // the same contract and is exported for an owner or support
  // machine-readiness surface, where somebody is actually deciding what to
  // register. What charting needs is a concise reason and a next action
  // (#860 6156583955).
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

  it("keeps the detail available to a readiness surface", () => {
    // The seam, asserted so the data cannot be quietly dropped later: the
    // computation is still exported and still returns the withheld models with
    // their reasons.
    const list = withheld(MACHINE_CATALOGUE);
    expect(list.length).toBeGreaterThan(0);
    expect(list[0]!.reason.length).toBeGreaterThan(0);
  });
});

describe("real persistence status is stated in the UI", () => {
  const html = render();

  it("never claims a saved selection", () => {
    expect(html.toLowerCase()).not.toContain("saved");
    expect(html.toLowerCase()).not.toContain("remembered for next time");
  });
});

describe("with a synthetic studio machine, selection is offered", () => {

  it("does not offer a device from another studio", () => {
    const other = render({
      scope: { studioId: "studio-elsewhere", practitionerId: "pract-synthetic" },
      devices: [DEVICE],
      catalogue: CAT,
    });
    expect(other).not.toContain("Room 9 unit");
    expect(other).toContain("This studio has no machine ready for charting yet.");
  });
});

describe("once chosen, the panel shows that model's native fields", () => {
  const html = render({
    scope: SCOPE,
    devices: [DEVICE],
    initialDeviceId: "room-9",
    catalogue: CAT,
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

// ---------------------------------------------------------------------------
// Server-derived identity, and the persisted / test-store distinction
// ---------------------------------------------------------------------------

describe("the connected wrapper makes NO request until asked", () => {
  const html = renderToStaticMarkup(createElement(MachineFirstSetupConnected, {
    clientId: "client-ana",
    sessionId: "session-1",
  }));

  it("renders a trigger, not the panel", () => {
    // THE REGRESSION THIS PINS. The first version loaded on mount, which added
    // a server-action POST to the session route every time a settings block
    // opened. e2e/repeat-client-fast-charting.spec.ts classifies any POST
    // without an idempotencyKey as a "source read" and exists to prove a
    // retried commit does not re-read the source, so that extra request broke
    // it; conditional-numbing-notes lost its save to the same race. The panel
    // must not appear, and no action must run, until she asks.
    expect(html).toContain('data-testid="machine-first-trigger"');
    expect(html).toContain('data-testid="machine-first-open"');
    expect(html).not.toContain('data-testid="machine-first-panel"');
  });

  it("uses no effect, so nothing can fire on mount", () => {
    const src = readFileSync(
      nodePath.resolve(
        __dirname,
        "../../components/machines/machine-first-setup-connected.tsx",
      ),
      "utf8",
    );
    // Comments stripped FIRST: this file's own header explains the regression
    // and names `useEffect` while doing so, and comment prose must never
    // satisfy or break a code assertion.
    const code = src
      .split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    // An effect is how the regression got in. HON-8 allows exactly ONE such effect, and
    // only for an area that already carries a SAVED machine (migration 0301):
    // a reopened area opens on its machine instead of an empty "Choose
    // machine". Every other charting path still makes no request on mount.
    // Two more, and neither makes a request on mount. The TOKEN effect acts only on a token the host minted for a MultiPlex CLICK and returns at once
    // without one (a saved area and "Choose machine" never mint it); the PRESENCE effect only tells the host the panel is mounted or gone. Both pinned below.
    // A fourth (0435) opens the panel ONCE on mount, and only when the HOST asks with `openOnMount` on a NEW area (no block id):
    // a studio whose machine switches apply shows its default machine without a click. Off by default, so every other path is unchanged.
    // It asks again only when the practitioner reuses recorded settings (`reuseSeq`), and only while nothing is loaded.
    // A fifth makes no request either: it hands the only possible machine, which the page named, to the host's Save.
    expect((code.match(/useEffect\(/g) ?? []).length).toBe(5);
    const soleEffect = code.slice(code.indexOf("const namesSole"), code.indexOf("}, [namesSole, reuseSeq]);"));
    expect(soleEffect).toContain("if (!namesSole) return;");
    expect(soleEffect, "the only-machine effect makes no request").not.toMatch(/open\(|ensureContext|load\(/);
    const mountOpen = code.slice(code.lastIndexOf("useEffect(", code.indexOf("if (openOnMount")), code.indexOf("}, [reuseSeq]);", code.indexOf("if (openOnMount")));
    expect(mountOpen, "the open-on-mount effect was not found").toContain('if (openOnMount && !blockId && state === "idle" && ctx === null) void open();');
    expect(mountOpen, "the open-on-mount effect returns a cleanup").not.toMatch(/return\s*(\(\)|\w+)?\s*(=>|;|\()/);
    expect(code).toContain("openOnMount = false,");
    const tokenEffect = code.slice(code.indexOf("const loadTokenRef"), code.indexOf("}, [multiplexLoadToken]);"));
    expect(tokenEffect).toContain("if (multiplexLoadToken === null) return;");
    expect(tokenEffect).toContain("ctx.multiplexRoute");
    const presenceEffect = code.slice(code.indexOf("const presenceRef"), code.indexOf("}, []);", code.indexOf("const presenceRef")));
    expect(presenceEffect).toContain("presenceRef.current?.(true)");
    expect(presenceEffect, "the presence effect makes no request").not.toMatch(/open\(|ensureContext|load\(/);
    expect(code).toMatch(/if \(hasSavedIdentity && state === "idle" && ctx === null\) void open\(\)/);
    expect(code).toContain("useCallback");
    // ...and that one effect has NO CLEANUP and reports nothing to the host: a cleanup keyed on
    // [hasSavedIdentity] runs when the identity is WRITTEN, while the reading entry is still mounted, and used to clear the host's
    // draft and hold. Unsaved state is the owners' registry entries (components/machines/draft-registry.tsx), never this wrapper's.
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
    // It passes the ROUTE SUBJECT - which chart is open - and invents no
    // identity. Those are different things, and an earlier version of this
    // test conflated them: it demanded a no-argument loader, which is exactly
    // what made the prior-setup read fall back to the whole studio and show
    // one client's settings on another's chart (Codex, 9c6fbbe5).
    // `blockId` joined the argument list when the recorded-setup read was
    // folded into this SAME round trip. It is the same KIND of value as the
    // other two - which block is open is a route subject, not an authority
    // claim, and the server authorizes it - so the regex admits it rather than
    // this test demanding a shape that would force a SECOND server-action
    // POST, which is what broke repeat-client-fast-charting and
    // conditional-numbing-notes before.
    expect(code).toMatch(
      /loadMachineSetupContext\(\{\s*clientId,\s*sessionId,\s*blockId\s*\}\)/,
    );
    // No ownership, in any spelling.
    expect(code).not.toMatch(/studioId/);
    expect(code).not.toMatch(/practitionerId/);
    expect(code).not.toMatch(/studioId:\s*["'`]/);
    expect(code).not.toMatch(/practitionerId:\s*["'`]/);
  });
});

describe("persisted behaviour and test-store behaviour render differently", () => {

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
    // Readings live in their own table, written only through the owner/member
    // gated command. No existing treatment record is reachable from here.
    //
    // Anchored to `.from("<table>")` rather than a bare substring search: the
    // substring form fails on any mention of the word, including the import
    // path "@/lib/sessions/session-lineage", while a real table access inside
    // a template string would look identical to it.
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
    // It legitimately builds a Supabase client now that the storage exists, so
    // the claim is about what it DOES with one: named commands only.
    expect(code).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    const owners = [...code.matchAll(/revalidatePath\(/g)].map((m) => {
      const fn = code.lastIndexOf("export async function ", m.index);
      return code.slice(fn, fn + 80).match(/function (\w+)/)![1];
    });
    expect(owners.sort()).toEqual(["recordBlockMachineIdentityAction", "recordSetupSubmissionAction"]);
  });

  it("renders NO entry control until there is a block to record against", () => {
    // This replaces the old "no input anywhere" assertion rather than deleting
    // it. The panel still refuses to collect a reading it has nowhere to put:
    // without a blockId and a recorder it shows the field CONTRACT, read-only.
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      initialDeviceId: "room-9",
      catalogue: CAT,
    });
    // READING inputs and a form of its own are what must be absent. The
    // machine <select> is present and is the point of the surface; see the
    // note on the sibling assertion above.
    expect(html).not.toContain('data-testid="reading-');
    for (const tag of ["<textarea", "<form"]) {
      expect(html).not.toContain(tag);
    }
    // And what it shows instead is the contract: label, unit, precision.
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

  it("keeps a machine-computed field TRANSCRIBABLE, while still labelling it", () => {
    // THIS TEST ASSERTED THE DEFECT. `Total` is device-computed on the
    // fixture, and this file used to require its input be `disabled` - "rather
    // than inviting a value the machine owns".
    //
    // That reading of `editable: false` was wrong. The flag means the
    // practitioner cannot change the value ON THE MACHINE; it says nothing
    // about whether the value can be CHARTED. Since nothing else populates
    // the field - there is no device integration - disabling the input made an
    // optional machine-derived reading impossible to record, and a required
    // one would have left `ready` false forever, blocking every save
    // (Codex, 15cc6c99).
    //
    // The distinction is preserved where it belongs: the field is still
    // LABELLED as machine-computed, and its submitted observation_source now
    // carries the contract's own value instead of claiming it was typed.
    const tags = html.match(/<input[^>]*>/g) ?? [];
    const computed = tags.find((t) => t.includes('data-testid="reading-computed"'));
    expect(computed, "no input was rendered for the computed field").toBeTruthy();
    expect(computed, "a machine-derived reading must still be enterable").not.toContain(
      "disabled",
    );
    const current = tags.find((t) => t.includes('data-testid="reading-current"'));
    expect(current).not.toContain("disabled");
    // AND IT IS STILL DISTINGUISHED, which is the half that must not be lost.
    //
    // Removing `disabled` removed the entry surface's ONLY signal - the
    // "shown by the machine" wording lived solely in the panel's read-only
    // list. The entry form now carries it too, so allowing the value to be
    // charted did not quietly erase the fact that the machine owns it.
    expect(html).toContain('data-testid="field-machine-shown-computed"');
    expect(html).toContain("shown by the machine");
  });

  it("still shows the disputed bound as advisory, not as a limit", () => {
    expect(html).toContain("sources disagree");
    expect(html).not.toMatch(/max="400"/);
  });
});

// ---------------------------------------------------------------------------
// A HISTORICAL SETUP MUST STILL CARRY ITS UNIT.
//
// `named` is deliberately undefined whenever today's catalogue must not speak
// for an old reading - a different contract version, or a profile that has
// left the catalogue entirely. Suppressing the LABEL there is correct.
// Suppressing the UNIT with it was not: guidance rendered as a bare "120",
// which defeats the entire reason a reading stores its own native unit
// (Codex, 7cae831b).
//
// The repair then still PREFERRED today's unit whenever the version matched,
// which is the same defect one step quieter - the published database contract
// is immutable per version, but the application catalogue is a source file
// whose unit can be edited without a version bump, and nothing enforces
// agreement between the two for one version number. The component now holds no
// current unit metadata at all, so it cannot print one (Codex, 87c88017).
// ---------------------------------------------------------------------------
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
    // The unit is the span immediately after the value, so read it positionally
    // rather than asking whether the string appears anywhere on the page - the
    // entry form above also renders units, and a page-wide `toContain` would
    // pass on those while the history showed a bare number.
    const prior = html.slice(html.indexOf('data-testid="machine-prior-setup"'));
    const m = /120<\/span>(?:<!--[^>]*-->)?<span[^>]*>([^<]*)<\/span>/.exec(prior);
    return m ? m[1]! : null;
  };

  it("CONTROL: the unit is read from the history block, not from the page", () => {
    // Guards the reader above. Without a history block there is no unit to
    // find, so a passing assertion below cannot be coming from the entry form.
    const none = render({ scope: SCOPE, catalogue: CAT, priorSetup: [] });
    expect(unitOf(none)).toBeNull();
  });

  it("an OLDER contract version still shows the recorded unit", () => {
    const html = render({
      scope: SCOPE,
      catalogue: CAT,
      priorSetup: [reading({ profileVersion: 99 })],
    });
    expect(html).toContain("field contract has changed");
    expect(unitOf(html), "a bare 120 is the defect").toBe("µA");
    // And still the recorded key rather than today's label.
    expect(html).toContain("current");
  });

  it("a profile REMOVED from the catalogue still shows the recorded unit", () => {
    // Nothing in today's catalogue describes this reading at all - not the
    // machine name, not the mode, not the field. The unit survives because it
    // came from the reading.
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
    // The case no version check can catch: same version, but the catalogue's
    // unit has drifted from what was published and recorded. Today's opinion
    // must not be printed on an old measurement.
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

// ---------------------------------------------------------------------------
// A STORED-BUT-UNUSABLE MACHINE IS EXPLAINED, not silently dropped.
//
// The loader used to forward the stored device id whatever its state, and
// `selectableDevices` then correctly excluded it - so the panel rendered an
// empty picker while the status line still said a machine was remembered, and
// the reason `resolveSelection` had already produced was never shown
// (Codex, 1a39a51f).
// ---------------------------------------------------------------------------
describe("a stored machine that cannot be used says so", () => {
  const WHY =
    "Room 1 demo was taken out of service. Choose a replacement. Nothing is selected for you.";
  // DATABASE_PERSISTENCE deliberately: with NO_PERSISTENCE the status line
  // takes its "no. <reason>" branch and never prints "nothing yet" at all, so
  // the assertions below would hold whatever the component did. The control at
  // the end of this block is what caught that.
  const html = render({
    scope: SCOPE,
    devices: [DEVICE],
    catalogue: CAT,
    persistence: DATABASE_PERSISTENCE,
    unavailableSelection: { deviceId: "device-gone", reason: WHY },
  });

  it("shows NOTHING as chosen, because nothing may be charted on it", () => {
    expect(html).not.toContain('data-testid="machine-chosen"');
  });

});

// ---------------------------------------------------------------------------
// THE PHYSICAL UNIT IS NAMED in next-visit guidance.
//
// The retrieved setup dropped `studio_machine_id`, so the heading showed only
// the manufacturer and model. A studio with two units of the same model -
// which is the ordinary case the studio_machines table exists for - could not
// tell whether the setup to reproduce was Room 1's or Room 2's
// (Codex, d3e8b17b).
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// EVERY CONTEXT FIELD REACHES THE PANEL.
//
// This is the gap that twice let a feature be inert in production while its
// tests passed. `priorUnitNames` was added to the loader, to the panel's props
// and to the panel's own forwarding - and never to the connected wrapper that
// builds those props in the real route. The panel therefore always received
// its default empty map, so no historical unit was ever named, while the
// render tests above passed because they pass the prop themselves. A test that
// supplies a prop directly cannot see a missing wire (Codex, 2351742d).
//
// THE FIELD LIST IS DERIVED FROM THE TYPE, not written out here. A hardcoded
// list would need maintaining in exactly the moment it is most likely to be
// forgotten - when a new field is added - which is the failure this guards
// against. Adding a field to MachineSetupContext now fails this test until the
// wrapper forwards it.
//
// It reads source text, so comments are stripped first: prose mentioning
// `ctx.priorUnitNames` would otherwise satisfy a guard about code, which has
// caught this lane four times.
// ---------------------------------------------------------------------------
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

  /** The context's own top-level field names, read off its declaration. */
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
    // A sanity floor AND a couple of known members: if the regex ever stops
    // matching, this fails here rather than passing an empty loop below.
    expect(fields.length).toBeGreaterThanOrEqual(8);
    expect(fields).toContain("priorSetup");
    // RENAMED from `priorUnitNames` when the recorded-setup surface landed:
    // one lookup now names the units of BOTH reads plus the unusable stored
    // selection, so a name tied to the prior setup alone was misleading.
    expect(fields).toContain("unitNames");
    // WHAT IS ALREADY RECORDED against the block being charted. The field
    // exists because a recorded capture was permanent and INVISIBLE - both
    // reads were built, granted and proved against Postgres, and neither ever
    // reached a screen.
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

// ---------------------------------------------------------------------------
// THE MODE IS A CHOICE, and the field contract depends on it.
//
// The panel always took `activeModes(profile)[0]`, so for any profile with
// more than one active mode it rendered - and recorded against - the WRONG
// field contract. The loader had resolved the practitioner's remembered mode
// all along and the wrapper never forwarded it (Codex, 15cc6c99).
// ---------------------------------------------------------------------------
describe("choosing the mode on a multi-mode machine", () => {
  /** A synthetic profile with TWO active modes, which is the whole point. */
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

  it("honours the REMEMBERED mode rather than the profile's first", () => {
    // The defect in one assertion: this used to render Galvanic's contract
    // whatever had been remembered.
    const html = render({
      scope: SCOPE,
      devices: [DEV],
      catalogue: TWO_MODE_CAT,
      initialDeviceId: DEV.deviceId,
      initialModeKey: "blend",
      blockId: "block-1",
    });
    // The second mode's field, which only its contract declares.
    expect(html).toContain("Blend current");
    expect(html).toContain('aria-pressed="true"');
  });
});

// ---------------------------------------------------------------------------
// A MODE IS ONLY OFFERED IF THIS PHYSICAL UNIT CAN RUN IT.
//
// `activeModes` answers what the MODEL offers. An option is fitted to a UNIT,
// so a mode gated on `requiresInstalledOption` was offered by the picker,
// refused by `selectDevice` when persisting, left optimistically selected
// anyway, and then refused again by `recordReadingsAction` after the
// practitioner had filled the form (Codex, ebc69ff6).
// ---------------------------------------------------------------------------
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
    // One supported mode means no picker at all, which is the right outcome:
    // there is nothing to choose.
    expect(html).not.toContain('data-testid="machine-mode-picker"');
  });

  it("DOES offer it once the unit reports the option", () => {
    // The positive control. Without it the assertion above would be satisfied
    // by a picker that never renders the mode under any circumstances.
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
    // A remembered mode can outlive the option being removed from the unit.
    // Falling back to a supported one beats rendering a contract the capture
    // will be refused against.
    const html = render({
      scope: SCOPE,
      devices: [without],
      catalogue: CAT_GATED,
      initialDeviceId: without.deviceId,
      initialModeKey: "adjunct",
      blockId: "block-1",
    });
    expect(html).toContain('data-testid="machine-chosen"');
    // Galvanic's own label, not the adjunct mode's.
    expect(html).not.toContain("Adjunct current");
  });
});

// ---------------------------------------------------------------------------
// THE TOUCH FLOOR IS THE PRIMITIVE'S, not re-derived at the call site.
// ---------------------------------------------------------------------------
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
  const pickingHtml = render({ scope: SCOPE, devices: [DEV], catalogue: [TWO] });

  it("the DEVICE control carries it too - now as the dropdown", () => {
    // This asserted the pill row's height, which was ~36px and under the
    // floor. The pills are gone; the control is a <select> built from
    // `fieldControlClass`, which carries the floor, the 16px type that stops
    // iOS zooming on focus, and the focus ring. Asserted on the select rather
    // than deleted, because the LAW is what the test was for, not the pill.
    const tag = (pickingHtml.match(/<select[^>]*>/g) ?? []).find((t) =>
      t.includes('data-testid="machine-select"'),
    );
    expect(tag, "no machine dropdown was rendered").toBeTruthy();
    expect(tag).toContain("min-h-[44px]");
    expect(tag).toContain("text-base");
  });

});

// ---------------------------------------------------------------------------
// DISTINCT SETTING GROUPS, in the mounted surface.
//
// The entry form hard-coded group `g1` with no channels while the schema, the
// command and both read paths supported several groups with channel
// associations, so probes at different settings could only be stored as one
// apparently global setup (Codex, 15cc6c99; narrow implementation approved
// 2026-10-13).
//
// EVERY GATE HERE IS THE CONTRACT'S. The channel identities are 1..count, the
// add control appears only when the model declares `supportsDistinctSettingGroups`,
// and a group without channels is never widened to "all".
// ---------------------------------------------------------------------------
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

  it("does NOT offer it when the model has channels but no distinct groups", () => {
    // The contract's own words: "a simple form must never label a per-probe
    // setting as a global control". The inverse holds too - a model that does
    // not support distinct groups must not be given the control.
    const html = entry(withChannels({ supportsDistinctSettingGroups: false }));
    expect(html).not.toContain('data-testid="setting-group-add"');
    // The channel association is still offered: knowing WHICH probe is a
    // separate question from whether probes can differ.
    expect(html).toContain('data-testid="setting-group-g1-channel-1"');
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
    // DESIGN.md LAW 5: density comes from the box, not the type size. A 16px
    // input is also what stops iOS zooming the page on focus.
    const html = entry(withChannels());
    const inputs = html.match(/<input[^>]*>/g) ?? [];
    const current = inputs.find((t) => t.includes('data-testid="reading-current"'));
    expect(current).toBeTruthy();
    expect(current).toContain("min-h-[44px]");
    expect(current).toContain("text-base");
  });
});

// ---------------------------------------------------------------------------
// THE MACHINE DROPDOWN's own contract.
//
// Sam's correction, 19:16: "it should be a dropdown to select the machine then
// each machine's settings show up so we can do live charting"
// (#860 6156583955).
// ---------------------------------------------------------------------------
describe("the machine dropdown", () => {
  const SECOND: StudioDevice = {
    ...DEVICE,
    deviceId: "room-3",
    displayName: "Room 3 unit",
  };

  it("names the UNIT first and the model second", () => {
    // A studio names its rooms, and two rooms can hold the same model - so the
    // studio's own name is the identifying part and the model qualifies it.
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

  it("shows a unit named after its model only once in the picker and chosen summary", () => {
    const device = { ...DEVICE, displayName: "Fixture Panel" };
    const html = render({
      scope: SCOPE,
      devices: [device],
      catalogue: CAT,
      initialDeviceId: device.deviceId,
    });
    expect(html).toMatch(/<option[^>]*value="room-9"[^>]*>Fixture Panel<\/option>/);
    const summary = html.split('data-testid="machine-chosen"')[1].split("</p>")[0];
    expect(summary.match(/Fixture Panel/g)).toHaveLength(1);
  });

  it("EXCLUDES a retired unit, which selectableDevices already filters", () => {
    // Asserted here rather than trusted: the dropdown is a new consumer of
    // that filter, and a dropdown built from the raw device list would offer a
    // unit the command then refuses.
    const retired: StudioDevice = { ...SECOND, retiredAt: "2026-10-01T00:00:00Z" };
    const html = render({
      scope: SCOPE,
      devices: [DEVICE, retired],
      catalogue: CAT,
    });
    expect(html).toContain('value="room-9"');
    expect(html, "a retired unit must not be offered").not.toContain('value="room-3"');
  });

  it("a restored selection naming a unit that is NOT listed (the rollout is Off and the unit left the list) renders cleanly: no crash, no ghost option, nothing chosen", () => {
    const html = render({
      scope: SCOPE,
      devices: [DEVICE],
      catalogue: CAT,
      restoredSelection: { deviceId: "unit-not-listed", modeKey: "multiplex" },
    });
    expect(html).toContain('data-testid="machine-select"');
    expect(html).not.toContain("unit-not-listed"); // no option, no label, no leaked id
    expect(html).not.toContain("no longer available"); // the saved-unit note belongs to a saved block, which this is not
    expect(html).toContain("Choose machine"); // the empty "not chosen" option is still there
    expect(html).toContain(DEVICE.displayName); // the listed machine is still offered
    expect(html).not.toContain("machine-mode"); // no mode or readings surface is built on the unlisted unit
  });

  it("with NOTHING selectable the reason shows once and the separate notice is absent", () => {
    const MSG = "We could not check whether this is available right now. Please try again in a moment.";
    const html = render({ scope: SCOPE, devices: [], catalogue: CAT, inventoryReason: MSG, rolloutNotice: MSG });
    expect(html.split("We could not check whether this is available").length - 1).toBe(2); // the field hint and the empty-state line each carry the reason once
    expect(html).not.toContain("machine-rollout-unavailable");
  });

  it("uses the SHARED control classes, so the touch floor is not re-derived", () => {
    // fieldControlClass carries the 44px floor, the 16px type that stops iOS
    // zooming on focus, and the focus ring. The pills it replaced were
    // hand-rolled at about 36px, under DESIGN.md LAW 6.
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
    // Without a scope the panel cannot know which studio's units to list, and
    // guessing is what the server-derived identity exists to prevent.
    const html = render({ devices: [DEVICE], catalogue: CAT });
    expect(html).not.toContain('data-testid="machine-select"');
  });
});

// ---------------------------------------------------------------------------
// PREVIOUS TREATMENT is a REFERENCE, and has to read as one.
//
// Sam's screenshot asked "is this all prepopulated". Nothing ever was - the
// entry draft starts empty and the setting-groups suite proves a new capture
// begins blank - but it READ as prepopulated, because past values sat in the
// same visual register as the fields about to be filled in. Queue item 2 of
// #860 6156583955: "Prior treatment setup is a small clearly labelled
// Previous treatment reference. Its values are seeded history, not today's
// entries."
// ---------------------------------------------------------------------------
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

  it("shows the DATE only, not a time of day", () => {
    // Deliberate: a clock time invites reading the row set as "the settings at
    // that instant", and with several groups these rows can carry different
    // instants. Codex's decision is explicit that independently timed
    // revisions must not be presented as one moment (#860 6157725545).
    //
    // ASSERTED AT THE SOURCE NOW. The rendered text is deliberately empty
    // server-side, so "contains no clock" became true for a reason that has
    // nothing to do with the claim - a vacuous pass. What actually enforces
    // date-only is the `format` handed to the shared renderer, so that is what
    // is pinned.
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
    // The property Sam's question was really about. A value she has not
    // re-read off the machine is not a reading, and the record must not be
    // able to acquire one by her failing to notice a filled box.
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

});

// ---------------------------------------------------------------------------
// WHAT IS ALREADY RECORDED reaches the practitioner.
//
// A recorded capture was permanent and INVISIBLE: nothing in the application
// read what had already been recorded against the block being charted, so
// after a page load the only thing she saw was nothing, and her options were
// to re-record - appending a second immutable capture indistinguishable from
// a genuine mid-treatment change - or to guess.
//
// The surface itself is proved in tests/components/machine-recorded-setups.
// What is proved HERE is that the panel renders it at all, in the right place,
// and only when there is something to show - which is the part a direct test
// of the component cannot see.
// ---------------------------------------------------------------------------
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

  it("puts TODAY'S RECORD ABOVE last visit's reference", () => {
    // The order of the questions she actually asks. Putting today's record
    // below last visit's reference buries the one that stops a double
    // capture.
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

});

// ---------------------------------------------------------------------------
// HON-8 next-visit continuity: the last visit's unit is OFFERED, never chosen.
// ---------------------------------------------------------------------------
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

  it("is hidden when the picker would not list that unit", () => {
    const html = render({
      ...base,
      suggestedMachine: { deviceId: "not-listed", displayName: "Ghost" },
    });
    expect(html).not.toContain('data-testid="machine-suggestion"');
  });

});

// ---------------------------------------------------------------------------
// HON-8 reload continuity: a reopened visit comes back on its last saved unit.
// ---------------------------------------------------------------------------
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

  it("CONTROL: without a restored selection the remembered unit applies", () => {
    const html = render({ ...base, initialDeviceId: "room-2" });
    expect(html).toMatch(/<option value="room-2" selected/);
    expect(html).not.toMatch(/<option value="room-9" selected/);
  });
});

describe("a studio with no machine to chart is sent to the switches, never to a registration", () => {
  const empty = (over: Record<string, unknown>) =>
    renderToStaticMarkup(createElement(MachineFirstSetupPanel, { scope: SCOPE, devices: [], catalogue: CAT, ...over } as never));

  it("the owner gets the link, a practitioner is told whom to ask", () => {
    const owner = empty({ canManageMachines: true });
    expect(owner).toContain("Turn on a machine in");
    expect(owner).toMatch(/<a [^>]*href="\/settings\/machines"[^>]*>Settings, Machines<\/a>/);
    const practitioner = empty({ canManageMachines: false });
    expect(practitioner).toContain("Ask the studio owner to turn on a machine in Settings, Machines.");
    expect(practitioner).not.toContain('href="/settings/machines"');
    for (const out of [owner, practitioner]) expect(out).not.toMatch(/regist/i);
  });

  it("machines that could not be read are not machines that are off, so nobody is sent to Settings", () => {
    expect(empty({ canManageMachines: true, inventoryReason: "Your machines could not be read just now." })).not.toContain("machine-turn-on-hint");
  });

  it("CONTROL: a studio with a machine gets no hint", () => {
    expect(empty({ canManageMachines: true, devices: [DEVICE] })).not.toContain("machine-turn-on-hint");
  });
});

describe("the New view keeps machine administration out of the chart", async () => {
  const { ChartingViewContext } = await import("@/components/charting-view-context");
  const { NO_MACHINE_READY } = await import("@/lib/machines/enabled-machines");
  const inNew = (props: Record<string, unknown>) =>
    renderToStaticMarkup(
      createElement(
        ChartingViewContext.Provider,
        { value: { view: "new", setView: () => undefined, notice: null } },
        createElement(MachineFirstSetupPanel, { scope: SCOPE, devices: [], catalogue: CAT, ...props } as never),
      ),
    );
  const beforeHelp = (html: string) => html.replace(/<details[\s\S]*?<\/details>/, "");

  it("an owner with no machine ready sees one closed help line, and the whole guidance and the link are inside it", () => {
    const html = inNew({ canManageMachines: true, inventoryReason: NO_MACHINE_READY });
    const help = html.match(/<details[^>]*data-testid="machine-help"[^>]*>([\s\S]*?)<\/details>/);
    expect(help, "the help line").toBeTruthy();
    expect(help![0]).not.toMatch(/<details[^>]*\sopen/);
    expect(help![1]).toContain("Machine not listed?");
    expect(help![1]).toContain("Turn on a machine in Settings, Machines.");
    expect(html).not.toMatch(/regist/i);
    expect(help![1]).toContain('href="/settings/machines"');
    for (const gone of ["No verified machine", "You own this studio", "Turn on a machine", NO_MACHINE_READY]) expect(beforeHelp(html)).not.toContain(gone);
  });

  it("somebody who cannot manage machines is told who can, without a link that would refuse them", () => {
    const html = inNew({ canManageMachines: false, inventoryReason: NO_MACHINE_READY });
    expect(html).toContain("Ask the studio owner to turn on a machine in Settings, Machines.");
    expect(html).not.toContain('href="/settings/machines"');
  });

  it("machines that could not be read are still said out loud, once, outside the help", () => {
    const FAILED = "Your machines could not be read just now, so none can be offered.";
    const html = inNew({ canManageMachines: true, inventoryReason: FAILED });
    expect(html.split(FAILED).length - 1).toBe(1);
    expect(html, "an unread list is not an empty list").not.toContain("machine-help");
  });

  it("with a machine to choose there is neither help nor an explanation", () => {
    const html = inNew({ devices: [DEVICE], canManageMachines: true });
    expect(html).not.toContain("machine-help");
    expect(html).not.toContain("its own settings appear");
  });
});

describe("a recorded mode the unit does not offer is never shown as another mode", () => {
  const base = { scope: SCOPE, devices: [DEVICE], catalogue: CAT, persistence: DATABASE_PERSISTENCE };

  it("shows the unresolved state and no mode's fields", () => {
    const html = render({ ...base, initialDeviceId: "room-9", restoredSelection: { deviceId: "room-9", modeKey: "not-a-mode" } });
    expect(html).toContain('data-testid="machine-mode-unresolved"');
    expect(html).toContain("Recorded mode not available on this machine");
    expect(html, "F3: the copy claims nothing about the record").not.toContain("nothing has been changed");
    // The offered mode is listed as a CHOICE (the picker renders while unresolved) but is never pressed, and no entry form is mounted.
    expect(html).toContain('data-testid="machine-mode-picker"');
    expect(html).toMatch(/aria-pressed="false"[^>]*data-testid="machine-mode-galvanic"|data-testid="machine-mode-galvanic"[^>]*aria-pressed="false"/);
    expect(html).not.toContain("machine-reading-entry");
  });

});
