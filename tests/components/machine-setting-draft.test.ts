import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import nodePath from "node:path";

import type { MachineProfile } from "@/lib/machines/profile-contract";

const { createElement } = await import("react");
const { renderToStaticMarkup } = await import("react-dom/server");
const { MachineSettingDraft, MachineSettingDraftReset } = await import(
  "@/components/machines/machine-setting-draft"
);

const PROFILE = {
  profileId: "fixture:draft",
  version: 1,
  family: "Synthetic/Demo",
  manufacturer: "Fixture",
  model: "Draft",
  availability: "active",
  verification: "device-confirmed",
  frequency: { kind: "not-applicable" },
  channels: {
    count: 2,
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
          advisory: [],
        },
      ],
    },
  ],
} as unknown as MachineProfile;

const html = renderToStaticMarkup(
  createElement(MachineSettingDraft, {
    profile: PROFILE,
    mode: PROFILE.modes[0]!,
    onDraftChange: () => {},
  }),
);

function assignedExpression(src: string, name: string): string {
  const m = new RegExp(`const ${name}\\s*=\\s*([^;]+);`).exec(src);
  if (!m) throw new Error(`no 'const ${name} = ...;' in source`);
  return m[1]!;
}

describe("the create-mode collector", () => {
  it("renders the machine's own fields", () => {
    expect(html).toContain('data-testid="machine-setting-draft"');
    expect(html).toContain('data-testid="field-label-current"');
    expect(html).toContain("(µA)");
    expect(html).toContain('data-testid="reading-current"');
  });

  it("SAYS that these save with the treatment area", () => {
    expect(html).toContain('data-testid="setting-draft-note"');
    expect(html).toMatch(/saved together with the treatment area/i);
    expect(html).toMatch(/one save/i);
  });

  it("offers NO save control of its own", () => {
    expect(html).not.toContain('data-testid="machine-reading-save"');
    expect(html).not.toContain("Save these settings");
    expect(html).not.toContain('data-testid="machine-reading-saved"');
  });

  it("starts EMPTY, so nothing can be recorded unread", () => {
    const input = (html.match(/<input[^>]*>/g) ?? []).find((t) =>
      t.includes('data-testid="reading-current"'),
    );
    expect(input, "no entry input was rendered").toBeTruthy();
    expect(input).not.toMatch(/value="[^"]+"/);
  });
});

describe("the handoff's shape, pinned on source", () => {
  const read = (rel: string) =>
    readFileSync(nodePath.resolve(__dirname, "../..", rel), "utf8").replace(
      /^\s*(\/\/|\*|\/\*).*$/gm,
      " ",
    );

  const DRAFT = "components/machines/machine-setting-draft.tsx";
  const PANEL = "components/machines/machine-first-setup-panel.tsx";
  const CONN = "components/machines/machine-first-setup-connected.tsx";
  const FORM = "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx";

  it("reports the NEXT draft, not the current state", () => {
    const src = read(DRAFT);
    expect(src).toMatch(/const report = \(\s*next: SettingGroupDraft\[\],/);
    expect(src).toMatch(/const next = f\(prev\);[\s\S]*?report\(next, live\);/);
  });

  it("assembles the groups so the host does not reimplement it", () => {
    expect(read(DRAFT)).toMatch(/assembleGroupSubmissions\(fieldGroups, next\)/);
  });

  it("delegates WHY a draft blocks to the shared rule", () => {
    const src = read(DRAFT);
    expect(src).toMatch(/draftBlocking\(profile, fieldGroups, next\)/);
    expect(
      src,
      "the rule must not be reimplemented here",
    ).not.toMatch(/missing a required field/);
  });

  it("the PANEL renders it only when there is no block AND a host to carry it", () => {
    expect(read(PANEL)).toMatch(/!blockId && onSettingDraft && mode \?/);
  });

  it("the PANEL supplies the identity, which the collector cannot know", () => {
    const src = read(PANEL);
    expect(src).toMatch(/deviceId: chosen\.device\.deviceId/);
    expect(src).toMatch(/profileVersion: chosen\.profile\.version/);
    expect(src).toMatch(/modeKey: mode\.key/);
  });

  it("the WRAPPER forwards it — the step that made two features inert", () => {
    expect(read(CONN)).toMatch(/onSettingDraft=\{onSettingDraft\}/);
  });

  it("the FORM supplies it ONLY in create mode", () => {
    expect(read(FORM)).toMatch(
      /onSettingDraft=\{block \? undefined : onSettingDraftChanged\}/,
    );
    expect(read(FORM)).toMatch(/setMachineDraft\(next\)/);
  });

  it("the FORM refuses to save a half-finished draft", () => {
    const src = read(FORM);
    expect(src).toMatch(/if \(machineDraft\?\.blocking\)/);
    expect(src).toMatch(/fail\(machineDraft\.blocking\)/);
  });

  it("the FORM OFFERS the retry, and keeps its key alive to make it safe", () => {
    const src = read(FORM);
    expect(src).toMatch(/INITIAL_SAVE_UNRESOLVED/);
    expect(src).toMatch(/setSaveUnresolved\(true\)/);
    expect(src, "the form still refuses the retry").not.toMatch(
      /if \(saveUnresolved\) \{\s*setError/,
    );
    expect(src).toMatch(/pendingSaveKey \?\? crypto\.randomUUID\(\)/);
    expect(src).toMatch(/prepareHandoff\(identity, chosen\.groups, \(\) => key\)/);
    expect(src).toMatch(/setPendingSaveKey\(null\)/);
  });

  it("the FORM keeps the key through a draft change ONLY while unresolved", () => {
    const drop = read(FORM).match(/if \(([^)]*)\) setPendingSaveKey\(null\)/);
    expect(drop, "the draft-change drop site was not found").toBeTruthy();
    expect(drop![1]).toContain("!saveUnresolved");
    expect(drop![1]).toContain("!resumeOwnsKey");
  });

  it("the FORM computes the settings ONCE per attempt", () => {
    const src = read(FORM);
    expect((src.match(/machineSetupForSave\(\)/g) ?? []).length).toBe(1);
    expect(src).toMatch(/const attachedSetup = machineSetupForSave\(\)/);
    expect(src).toMatch(/initialSetup: attachedSetup/);
  });

  it("the FORM mints the retry key ONCE, through prepareHandoff", () => {
    const src = read(FORM);
    expect(src).toMatch(/prepareHandoff\(identity, chosen\.groups,/);
    expect(src).toMatch(/initialSetup: attachedSetup/);
    expect((src.match(/randomUUID/g) ?? []).length).toBe(2);
    expect(src).toMatch(/bareCreateKeyRef\.current \?\?= crypto\.randomUUID\(\)/);
  });
});
describe("switching machine or mode clears the collected draft", () => {
  const read = (rel: string) =>
    readFileSync(nodePath.resolve(__dirname, "../..", rel), "utf8").replace(
      /^\s*(\/\/|\*|\/\*).*$/gm,
      " ",
    );
  const DRAFT_SRC = "components/machines/machine-setting-draft.tsx";
  const PANEL_SRC = "components/machines/machine-first-setup-panel.tsx";
  const ENTRY_SRC = "components/machines/machine-reading-entry.tsx";
  const FIELDS_SRC = "components/machines/setting-draft-fields.tsx";
  const CONN_SRC = "components/machines/machine-first-setup-connected.tsx";
  const PRIOR_SRC = "components/machines/machine-prior-setup.tsx";
  const QUERIES_SRC = "lib/machines/machine-queries.ts";
  const SAVE_ATTEMPT_SRC = "lib/machines/save-attempt.ts";
  const MIGRATION_SRC =
    "supabase/migrations/0223_machine_inventory_and_setup_readings.sql";
  const SYNTH_SRC = "lib/machines/synthetic-profile.ts";
  const LOCAL_ENV_SRC = "e2e/helpers/local-env.ts";
  const SETUP_ACTIONS_SRC =
    "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts";
  const ACTIONS_SRC =
    "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts";
  const FORM_SRC =
    "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx";

  it("the collector reports an EMPTY draft on mount", () => {
    const src = read(DRAFT_SRC);
    expect(src).toMatch(
      /useEffect\(\(\) => \{[^]*?else onDraftChange\(\{ groups: \[\], blocking: null \}\);/,
    );
  });

  it("reports on MOUNT ONLY, not on every render", () => {
    const src = read(DRAFT_SRC);
    const at = src.indexOf("onDraftChange({ groups: [], blocking: null })");
    expect(at, "the collector's mount report must be findable").toBeGreaterThan(-1);
    const deps = /\}, (\[[^\]]*\])\);/.exec(src.slice(at));
    expect(deps, "the effect's dependency list must be findable").not.toBeNull();
    expect(deps![1], "a non-empty dependency list clears live typing").toBe("[]");
  });

  it("the PANEL remounts the collector on any identity change", () => {
    const src = read(PANEL_SRC);
    const arm = src.slice(src.indexOf("!blockId && onSettingDraft && mode ?"));
    expect(arm).toMatch(/key=\{`\$\{chosen\.device\.deviceId\}::\$\{chosen\.profile\.profileId\}::\$\{chosen\.profile\.version\}::\$\{mode\.key\}`\}/);
  });

  it("the PANEL clears the host's draft when NO collector renders", () => {
    const src = read(PANEL_SRC);
    expect(src).toMatch(/!blockId && onSettingDraft && !\(chosen && mode\) && \(/);
    expect(src).toMatch(/<MachineSettingDraftReset onSettingDraft=\{onSettingDraft\} \/>/);
  });

  it("the ENTRY form's next capture keeps the prior group identities", () => {
    const src = read(ENTRY_SRC);
    expect(src).toMatch(/reseedFromRecord\(\);/);
    expect(src).toMatch(/const reseedFromRecord = \(\) => \{/);
    expect(
      src,
      "resetting to firstGroup() is what renumbered her groups",
    ).not.toMatch(/setGroups\(firstGroup\(\)\)/);
    expect(
      src,
      "carrying the draft forward preserves `recorded: false` on a saved group",
    ).not.toMatch(/setGroups\(clearedForNextCapture\)/);
  });

  it("the ENTRY form SEEDS its draft from what is already recorded", () => {
    const src = read(ENTRY_SRC);
    expect(src).toMatch(/useState<SettingGroupDraft\[\]>\(\(\) =>\s*groupsFromRecorded\(/);
    expect(src).toMatch(/groupsFromRecorded\(recordedGroups, \{/);
    expect(
      src,
      "a bare firstGroup initializer is the reload defect",
    ).not.toMatch(/useState<SettingGroupDraft\[\]>\(firstGroup\)/);
  });

  it("the entry form's ordinal STARTS from that seed", () => {
    const src = read(ENTRY_SRC);
    expect(src).toMatch(/useState\(\(\) => highestOrdinal\(groups\)\)/);
    expect(src).not.toMatch(/const \[groupOrdinal, setGroupOrdinal\] = useState\(1\)/);
  });

  it("the PANEL actually forwards the recorded groups to it", () => {
    const src = read(PANEL_SRC);
    expect(src).toMatch(/recordedGroups=\{recordedSetup\}/);
  });

  it("the ENTRY form freezes the draft while a save is unresolved", () => {
    const src = read(ENTRY_SRC);
    expect(src).toMatch(/const frozen = !canEditDraft\(\s*save\s*,\s*pending\s*\)/);
    expect(src).toMatch(/frozen=\{frozen\}/);
  });

  it("and what it reports to the PANEL is the TRANSPORT hold, not the whole freeze", () => {
    const src = read(ENTRY_SRC);
    expect(src).toMatch(/unresolved: transportHold/);
    expect(src).not.toMatch(/unresolved: frozen\b/);
    expect(src).not.toMatch(/unresolved: save\.unresolved/);
    const hold = assignedExpression(src, "transportHold");
    expect(hold, "an acknowledged save still holds the host's controls").not.toMatch(
      /recorded|canEditDraft/,
    );
  });

  it("while the ENTRY's own fields stay frozen after an acknowledged save", () => {
    const src = read(ENTRY_SRC);
    expect(assignedExpression(src, "frozen")).toMatch(/canEditDraft\(/);
  });

  it("and refuses the edit at the HANDLER, not only at the controls", () => {
    const src = read(ENTRY_SRC);
    expect(src).toMatch(/const editDraft = [^;]*\{\s*(\/\/[^\n]*\n\s*)*if \(frozen\) return;/);
  });

  it("every draft control in the shared fields takes the freeze", () => {
    const src = read(FIELDS_SRC);
    const disabled = src.match(/disabled=\{frozen\}/g) ?? [];
    expect(
      disabled.length,
      "a draft control was added without the freeze",
    ).toBeGreaterThanOrEqual(3);
    expect(src).toMatch(/disabled=\{frozen\}[\s\S]{0,80}data-testid="setting-group-add"/);
    expect(src).toMatch(/data-testid="setting-draft-frozen"/);
  });

  it("the CREATE-MODE collector refuses the edit at its own handler", () => {
    const src = read(DRAFT_SRC);
    expect(src).toMatch(/const editDraft = [^;]*\{\s*(\/\/[^\n]*\n\s*)*if \(frozen\) return;/);
  });

  it("the INITIAL save freezes its payload at the setter", () => {
    const src = read(FORM_SRC);
    const frozenExpr = assignedExpression(src, "draftFrozen");
    expect(
      frozenExpr,
      "the freeze does not cover the request's own duration",
    ).toContain("pending");
    expect(
      frozenExpr,
      "the freeze does not cover the unresolved aftermath",
    ).toContain("saveUnresolved");
    expect(src).toMatch(
      /const setDraft: typeof setDraftRaw = \(\.\.\.args\) => \{\s*if \(draftFrozen\) return;/,
    );
    const rawUses = (src.match(/setDraftRaw\(/g) ?? []).length;
    expect(rawUses, "something bypasses the frozen setter").toBe(1);
  });

  it("and the machine settings freeze with it, being the same payload", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(/settingDraftFrozen=\{draftFrozen\}/);
    expect(src).toMatch(/disabled=\{pending \|\| draftFrozen\}/);
    const panel = read(PANEL_SRC);
    expect(panel).toMatch(/frozen=\{settingDraftFrozen\}/);
    const conn = read(CONN_SRC);
    expect(conn).toMatch(/settingDraftFrozen=\{settingDraftFrozen\}/);
  });

  it("a stale selection write cannot overwrite a newer pick", () => {
    const src = read(PANEL_SRC);
    expect(src).toMatch(/const selectionRequestRef = useRef\(0\)/);
    const tokens = src.match(/const token = \+\+selectionRequestRef\.current;/g) ?? [];
    expect(tokens.length, "both selection writers must take a token").toBe(2);
    const guards = src.match(/if \(token !== selectionRequestRef\.current\) return;/g) ?? [];
    expect(guards.length, "both writers must drop a stale completion").toBe(2);
  });

  it("a post-commit read failure is reported as UNRESOLVED, not as a failure", () => {
    const src = read(ACTIONS_SRC);
    const i = src.indexOf("if (blockReadErr || !blockRow)");
    expect(i, "the read-back failure branch is gone").toBeGreaterThan(-1);
    const j = src.indexOf("const block = blockRow as SessionBlock", i);
    expect(j, "the end of the branch is gone").toBeGreaterThan(i);
    expect(
      src.slice(i, j),
      "the post-commit read failure no longer reports the unresolved outcome",
    ).toMatch(/return unresolvableResponse\(\);/);
    const helper = src.slice(
      src.indexOf("const unresolvableResponse"),
      src.indexOf("const createdBlockId"),
    );
    expect(helper, "the shared outcome is gone").toMatch(/withSetup/);
    expect(helper).toMatch(/unresolved: true as const,/);
    expect(helper).toMatch(/error: INITIAL_SAVE_UNRESOLVED,/);
  });

  it("and the form already freezes on exactly that signal", () => {
    const src = read(FORM_SRC);
    expect(src).toMatch(/if \("unresolved" in res && res\.unresolved\) \{[\s\S]*?setSaveUnresolved\(true\)/);
    expect(assignedExpression(src, "draftFrozen")).toContain("saveUnresolved");
  });

  it("the stale-group refusal REACHES the action, hop by hop", () => {
    const entry = read(ENTRY_SRC);
    expect(entry, "1/3 the entry does not capture the recorded set").toMatch(
      /const \[expectedGroupKeys, setExpectedGroupKeys\] = useState<string\[\]>\(\(\) =>/,
    );
    expect(entry, "2/3 the captured set never leaves the entry").toMatch(
      /idempotencyKey: key,\s*groups: submissions,\s*expectedGroupKeys,/,
    );

    const actions = read(SETUP_ACTIONS_SRC);
    expect(
      actions,
      "3/3 the comparison is not the condition that refuses",
    ).toMatch(
      /if \(recordedGroupsMoved\(input\.expectedGroupKeys, seen\)\) \{\s*return \{ ok: false, code: "rejected", error: SETUP_GROUPS_MOVED \};\s*\}/,
    );
    const i = actions.indexOf("recordedGroupsMoved(input.expectedGroupKeys");
    const j = actions.indexOf("const out = await recordSetupSubmission(db, {");
    expect(
      i,
      "3/3 the comparison happens AFTER the write, which is no guard at all",
    ).toBeLessThan(j);
  });

  it("and a FAILED read of the recorded groups refuses, rather than skipping the guard", () => {
    const actions = read(SETUP_ACTIONS_SRC);
    const i = actions.indexOf(
      'if (input.expectedGroupKeys && groups.some((g) => g.groupKey !== null)) {',
    );
    expect(i, "the staleness block is gone").toBeGreaterThan(-1);
    const block = actions.slice(i, actions.indexOf("const out = await recordSetupSubmission", i));
    expect(
      block,
      "an unreadable recorded set no longer refuses, so the guard is skipped exactly when it matters",
    ).toMatch(
      /if \(!current\.ok\) \{\s*return \{ ok: false, code: "rejected", error: SETUP_GROUPS_MOVED \};\s*\}/,
    );
  });

  it("and it only applies to a REVISE, because a new group cannot collide", () => {
    const actions = read(SETUP_ACTIONS_SRC);
    expect(
      actions,
      "the staleness refusal applies to new groups too, which can no longer collide",
    ).toContain("groups.some((g) => g.groupKey !== null)");
  });

  it("and the claim is OPTIONAL, so an older caller is not silently blocked", () => {
    const actions = read(SETUP_ACTIONS_SRC);
    expect(actions).toMatch(/expectedGroupKeys\?: string\[\];/);
    expect(actions).toMatch(/if \(input\.expectedGroupKeys &&/);
  });

  it("a malformed CREATE success is unresolved, exactly like the read-back failure", () => {
    const src = read(ACTIONS_SRC);
    const i = src.indexOf("if (!createdBlockId)");
    expect(i, "the malformed-success branch is gone").toBeGreaterThan(-1);
    const j = src.indexOf("const { data: blockRow", i);
    expect(j, "the read-back that bounds this branch is gone").toBeGreaterThan(i);
    const branch = src.slice(i, j);
    expect(
      branch,
      "a malformed create success is still reported as a definitive failure",
    ).toMatch(/return unresolvableResponse\(\);/);
  });

  it("a PRE-WRITE lineage refusal on the CREATE path is rejected, not unresolved", () => {
    const src = read(ACTIONS_SRC);
    const i = src.indexOf("export async function createTreatmentAreaWithEntryAction");
    expect(i, "the create action is gone").toBeGreaterThan(-1);
    const after = src.slice(i);
    const body = after.slice(0, after.indexOf("export async function", 1));
    expect(
      body,
      "the create action must catch the lineage refusal rather than let it reach the form's catch",
    ).toMatch(/catch \(cause\) \{[\s\S]{0,400}?cause instanceof SessionLineageError/);
    const lineage = /cause instanceof SessionLineageError\) \{\s*return \{([\s\S]{0,400}?)\};/.exec(
      body,
    );
    expect(lineage, "the lineage refusal's result was not found").toBeTruthy();
    expect(lineage![1]).toContain("ok: false");
    expect(
      lineage![1],
      "a pre-write refusal was reported as possibly-committed",
    ).not.toContain("unresolved");

    expect(
      body,
      "a non-lineage throw is swallowed, which would eat Next's redirect",
    ).toMatch(/throw cause;/);
  });

  it("a PRE-WRITE lineage refusal is rejected, not unresolved", () => {
    const src = read(SETUP_ACTIONS_SRC);
    expect(
      src,
      "the recorder must catch the lineage refusal rather than let it reach the entry's catch",
    ).toMatch(/catch \(e\) \{[\s\S]{0,400}?e instanceof SessionLineageError/);
    expect(
      src,
      "and report it as a definite non-write",
    ).toMatch(/e instanceof SessionLineageError[\s\S]{0,300}?code: "rejected"/);

    expect(
      src,
      "an unrecognised failure must keep its throw, so it still reaches the unknown path",
    ).toMatch(/catch \(e\) \{[\s\S]{0,700}?throw e;\s*\}/);
  });

  it("the owners of \"a save is unresolved\" are ENUMERATED, so a fourth is loud", () => {
    const OWNERS: Array<[string, string]> = [[FORM_SRC, "saveUnresolved"]];

    const found: string[] = [];
    for (const src of [FORM_SRC, PANEL_SRC, CONN_SRC, ENTRY_SRC]) {
      const text = read(src);
      for (const m of text.matchAll(
        /const \[(\w*[Uu]nresolved)\s*,\s*set\w+\]\s*=\s*useState/g,
      )) {
        found.push(`${src}:${m[1]}`);
      }
    }

    expect(
      found.sort(),
      "the set of components owning unresolved-save state changed. A new owner must be read by EVERY dismiss and identity control, or it is the round-20 defect again — and if the single-owner refactor has landed, this census should be deleted rather than extended",
    ).toEqual(OWNERS.map(([f, n]) => `${f}:${n}`).sort());

    expect(found.length, "no unresolved-state owners were found at all").toBe(1);
  });

  it("DISMISSAL freezes on a REVISION save too, not only the create save", () => {
    const form = read(FORM_SRC);
    const cancel = form.match(
      /disabled=\{([^}]*)\}\s*\n\s*data-testid="cancel-treatment-area"/,
    );
    expect(
      cancel,
      "the Cancel button's disabled expression was not found — this guard would be blind",
    ).toBeTruthy();
    expect(
      cancel![1],
      "Cancel must observe the create-mode save",
    ).toMatch(/saveUnresolved/);
    expect(
      cancel![1],
      "Cancel must observe the panel's REVISION save as well, or one click discards the retry key on an existing block",
    ).toMatch(/revisionUnresolved/);

    expect(form).toMatch(/const revisionUnresolved = draftRegistry\.view\.anyUnresolved;/);
    expect(form).not.toMatch(/setRevisionUnresolved/);
  });

  it("and the panel's revision state REACHES the host through the registry, not through props", () => {
    const entry = read(ENTRY_SRC);
    expect(entry, "1/3 the entry writes its transport hold to the registry").toMatch(
      /useReportDraft\(\{ draft: hasDraft, unresolved: transportHold \}\)/,
    );
    const hold = assignedExpression(entry, "transportHold");
    expect(hold, "1/3 the reported hold misses the in-flight window").toContain("pending");
    expect(hold, "1/3 the reported hold misses an unknown outcome").toContain("save.unresolved");
    const panel = read(PANEL_SRC);
    expect(panel, "2/3 the panel reads the derived view").toMatch(/anyUnresolved: revisionUnresolved\s*\} = useDraftView\(\)/);
    const form = read(FORM_SRC);
    expect(form, "3/3 the host reads the derived view").toMatch(/revisionUnresolved = draftRegistry\.view\.anyUnresolved/);
    for (const [name, text] of [["connector", read(CONN_SRC)], ["panel", panel], ["entry", entry]] as const) {
      expect(text, `${name} no longer takes a draft/hold callback`).not.toMatch(/onRevisionUnresolved|onRevisionDraft|onUnresolvedChange/);
    }
    expect(entry, "the entry takes no draft callback").not.toMatch(/onDraftChange/);
    expect(read(CONN_SRC), "the connector takes no draft callback").not.toMatch(/onDraftChange/);
  });

  it("the revision hold is RELEASED when the unavailable record unmounts the entry", () => {
    const panel = read(PANEL_SRC);
    expect(panel, "the entry is unmounted by recordedSetupUnavailable (the premise of this guard)").toMatch(
      /recordAndCount && mode && !recordedSetupUnavailable \?/,
    );
    expect(panel, "a manual reset of the hold is back").not.toMatch(/setRevisionUnresolved/);
  });

  it("EVERY relayed failure on the recorder path carries the outcome code", () => {
    const relayedFailures = (text: string): string[] =>
      [...text.matchAll(/\{[^{}]*ok:\s*false[^{}]*\}/gs)]
        .map((m) => m[0])
        // Only failures RELAYING an upstream result. A guard clause that
        // refuses before the recorder is called has no code to carry.
        .filter((f) => /\bout\./.test(f));

    const conn = read(CONN_SRC);
    expect(
      conn,
      "the connector must delegate the relay, not rebuild it inline",
    ).toMatch(/return relayRecordResult\(out\);/);

    const relayStart = conn.indexOf("export function relayRecordResult");
    const relayEnd = conn.indexOf("export function MachineFirstSetupConnected");
    expect(
      relayStart >= 0 && relayEnd > relayStart,
      "relayRecordResult was not found above the component",
    ).toBe(true);
    const relay = [conn.slice(relayStart, relayEnd)];

    let checked = 0;
    for (const [what, text] of [
      ["the relay", relay![0]],
      ["the action", read(SETUP_ACTIONS_SRC)],
    ] as const) {
      for (const failure of relayedFailures(text)) {
        checked += 1;
        expect(
          failure.replace(/\s+/g, " "),
          `${what} relays a failure without its code — this is exactly where the unknown outcome was lost`,
        ).toMatch(/code/);
      }
    }
    expect(
      checked,
      "fewer relayed failures were found than the recorder path has — the scan is missing a shape",
    ).toBeGreaterThan(1);
  });

  it("a TRANSPORT failure on the settings save is unknown, not refused", () => {
    const q = read(QUERIES_SRC);
    expect(
      q,
      "the query must mark a non-definitive error as unresolved",
    ).toMatch(/unresolved: !isDefinitiveDatabaseAnswer\(error\)/);

    const actions = read(SETUP_ACTIONS_SRC);
    expect(
      actions,
      "the action must forward it rather than collapsing it to `rejected`",
    ).toMatch(/code: out\.unresolved \? "unknown" : "rejected"/);

    const save = read(SAVE_ATTEMPT_SRC);
    expect(
      save,
      "the unknown code must still reach the unknown outcome",
    ).toMatch(/if \(out\.code === "unknown"\) return \{ kind: "unknown" \};/);

    const entry = read(ENTRY_SRC);
    expect(
      entry,
      "the entry must delegate the mapping, not re-derive it",
    ).toMatch(/outcomeFromRecordResult\(out, submissions\.length\)/);
  });

  it("and so is a transport failure on the INITIAL save", () => {
    const src = read(ACTIONS_SRC);
    expect(src).toMatch(
      /if \(\(withSetup \|\| bareKey\) && !isDefinitiveDatabaseAnswer\(cmdErr\)\) \{/,
    );
    expect(
      src,
      "the unresolved path must stay behind a retry key (withSetup or bareKey)",
    ).toMatch(
      /if \(\(withSetup \|\| bareKey\) && !isDefinitiveDatabaseAnswer\(cmdErr\)\) \{[\s\S]{0,400}?unresolved: true as const/,
    );
  });

  it("the post-save refresh brings the UNIT NAMES with it", () => {
    const actions = read(SETUP_ACTIONS_SRC);
    expect(
      actions,
      "the refresh action must resolve names server-side — only the server can see a RETIRED unit",
    ).toMatch(/return \{ ok: true, readings: got\.value, unitNames \};/);
    expect(actions).toMatch(/await machinesByIds\(db, scope\.studioId, ids\)/);
    expect(
      actions,
      "a failed name lookup must not turn the whole read into a failure",
    ).toMatch(/if \(named\.ok\) for \(const m of named\.value\)/);
  });

  it("and MERGES them, because the refresh only re-reads this block", () => {
    const conn = read(CONN_SRC);
    expect(conn).toMatch(
      /unitNames: \{ \.\.\.prev\.unitNames, \.\.\.fresh\.unitNames \}/,
    );
    expect(
      conn,
      "a bare assignment would drop the names the refresh never re-reads",
    ).not.toMatch(/unitNames: fresh\.unitNames\b/);
  });

  it("DISMISSAL is frozen too, not just the payload", () => {
    const src = read(FORM_SRC);
    const cancel = src.match(
      /disabled=\{([^}]*)\}\s*\n\s*data-testid="cancel-treatment-area"/,
    );
    expect(
      cancel,
      "the Cancel button's disabled expression was not found — this guard would be blind",
    ).toBeTruthy();
    expect(
      cancel![1],
      "Cancel must observe the unresolved save, or one click discards the retry key",
    ).toMatch(/saveUnresolved/);

    const save = src.match(
      /onClick=\{submit\}\s*\n\s*disabled=\{([^}]*)\}/,
    );
    expect(save, "the Save button's disabled expression was not found").toBeTruthy();
    expect(
      save![1],
      "Save must stay live through every CREATE-mode unresolved state — it is the recovery",
    ).not.toMatch(/saveUnresolved|[Ff]rozen/);
    expect(
      save![1],
      "Save must be held while a machine REVISION is unresolved, or it closes the form and discards the retry key",
    ).toMatch(/revisionUnresolved/);
  });

  const SAVE_DISABLED_ALLOWED = [
    "pending",
    "resume",
    "state",
    "resumeChoicePending",
    "resumedNeedsSettings",
    "resumedUnconfirmed",
    "revisionUnresolved",
    "identityWritePending",
    "multiplexLoad",
  ];
  const saveDisabledIdentifiers = (expr: string) =>
    [
      ...new Set(
        expr
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/[^\n]*/g, "")
          .replace(/"[^"]*"|'[^']*'/g, "")
          .match(/[A-Za-z_]\w*/g) ?? [],
      ),
    ].filter((id) => !["true", "false", "null", "undefined"].includes(id));

  it("the host Save observes ONLY a listed set of flags (R1: create-mode flags are listed positively)", () => {
    const save = read(FORM_SRC).match(/onClick=\{submit\}\s*\n\s*disabled=\{([\s\S]*?)\}\s*\n\s*data-testid="save-treatment-area"/);
    expect(save, "the Save button's disabled expression was not found - this guard would be blind").toBeTruthy();
    const ids = saveDisabledIdentifiers(save![1]!);
    expect(ids.length, "the identifier scan found nothing").toBeGreaterThanOrEqual(5);
    expect(
      ids.filter((id) => !SAVE_DISABLED_ALLOWED.includes(id)),
      "Save observes a flag this list does not know: decide whether it is a create-mode flag (keep it OFF Save) or a revision hold, then add it here",
    ).toEqual([]);
  });

  it("CONTROL: the scan catches a new, differently named flag", () => {
    const ids = saveDisabledIdentifiers('pending || resume.state === "saved" || newSaveHeld || revisionUnresolved');
    expect(ids.filter((id) => !SAVE_DISABLED_ALLOWED.includes(id))).toEqual(["newSaveHeld"]);
  });

  const stripComments = (t: string) => t.replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
  it("the form renders the connected panel unconditionally (R2)", () => {
    const form = stripComments(read(FORM_SRC));
    const at = form.indexOf("<MachineFirstSetupConnected");
    expect(at, "the connected panel is no longer rendered by the form").toBeGreaterThan(-1);
    const before = form.slice(Math.max(0, at - 200), at).trimEnd();
    expect(
      before,
      "the connected panel is now rendered under a condition; it could unmount while a revision is unresolved and leave Save and Cancel disabled",
    ).not.toMatch(/(&&|\?|:)\s*\(?$/);
  });

  it("the connected wrapper never clears its context after the first load (R2)", () => {
    const conn = stripComments(read(CONN_SRC));
    expect(conn, "the wrapper can null its context, which unmounts the panel").not.toMatch(
      /setCtx\(\s*(null|\(\)\s*=>\s*null)\s*\)/,
    );
    expect(conn, "the wrapper's own reset path is gone - this guard would be blind").toMatch(/setCtx\(/);
  });

  it("previous-treatment units go through the sentinel rule", () => {
    const src = read(PRIOR_SRC);
    expect(src).toMatch(/recordedUnitLabel\(r\.nativeUnit\)/);
    expect(
      src,
      "a bare nativeUnit render is how the sentinel leaked onto the screen",
    ).not.toMatch(/\{r\.nativeUnit\}\s*\n/);
  });

  it("the setup WRITE actions are bound to the authorized route", () => {
    const src = read(SETUP_ACTIONS_SRC);
    const bodyOf = (name: string) => {
      const at = src.indexOf(`export async function ${name}(`);
      expect(at, `${name} is not in the actions file`).toBeGreaterThan(-1);
      const next = src.indexOf("\nexport async function ", at + 1);
      return src.slice(at, next === -1 ? undefined : next);
    };
    for (const fn of [
      "recordReadingsAction",
      "recordSetupSubmissionAction",
      "readingsForBlockAction",
    ]) {
      expect(
        bodyOf(fn),
        `${fn} takes a block id and must authorize the route`,
      ).toMatch(
        /await assertSessionForClient\(scope\.studioId, input\.clientId, input\.sessionId\)/,
      );
    }
  });

  it("and the READ is bound too, which the finding did not name", () => {
    const src = read(SETUP_ACTIONS_SRC);
    expect(src).toMatch(
      /export async function readingsForBlockAction\(input: \{[\s\S]{0,160}?clientId: string;[\s\S]{0,80}?sessionId: string;/,
    );
    expect(src).not.toMatch(
      /export async function readingsForBlockAction\(\s*blockId: string,\s*\)/,
    );
    // Taking the ids is not checking them; the per-function assertion above
    // is what proves the check runs on this path too.
  });

  it("the panel supplies the route, and the collector does not", () => {
    const conn = read(CONN_SRC);
    expect(conn).toMatch(/recordSetupSubmissionAction\(\{\s*\.\.\.input,\s*clientId,\s*sessionId,(\s*expectedUpdatedAt: blockVersion \?\? null,)?\s*\}\)/);
  });

  it("selection writes are SERIALISED, not just de-duplicated on return", () => {
    const src = read(PANEL_SRC);
    expect(src).toMatch(/const \[selectionPending, setSelectionPending\] = useState\(false\)/);
    const sets = src.match(/setSelectionPending\(true\)/g) ?? [];
    expect(sets.length, "both writers must take the lock").toBe(2);
    const clears = src.match(/setSelectionPending\(false\)/g) ?? [];
    expect(clears.length, "both writers must release it").toBe(2);
    expect((src.match(/\} finally \{\s*(\/\/[^\n]*\n\s*)*setSelectionPending\(false\);/g) ?? []).length).toBe(2);
    expect(src).toMatch(/disabled=\{[\s\S]{0,80}?selectionPending/);
    expect(
      (src.match(/selectionPending \|\| identityFrozen|selectionPending \|\| /g) ?? [])
        .length,
      "both the picker and the mode buttons must observe it",
    ).toBeGreaterThanOrEqual(2);
  });

  it("the recorded-reading READ binds the block to the session in a query", () => {
    const src = read(QUERIES_SRC);
    expect(src).toMatch(
      /export async function readingsForBlock\([\s\S]{0,2600}?sessionId: string,\s*\n[\s\S]{0,300}?\):/,
    );
    expect(src).toMatch(
      /db\.rpc\("setup_readings_for_block", \{\s*p_block_id: blockId,\s*p_session_id: sessionId,\s*\}\)/,
    );
  });

  it("every read call site passes the authorized session with the block", () => {
    const src = read(SETUP_ACTIONS_SRC);
    const calls = src.match(/readingsForBlock\(db, [^)]*\)/g) ?? [];
    expect(calls.length, "no reads found — the guard is looking at nothing").toBeGreaterThan(1);
    for (const call of calls) {
      expect(call, "a block id travelled without its session").toMatch(
        /readingsForBlock\(db, input\.blockId, input\.sessionId\)/,
      );
    }
  });

  it("the synthetic-profile gate parses the hostname instead of searching it", () => {
    const src = read(SYNTH_SRC);
    expect(src).toMatch(/return isLoopbackUrl\(url\)/);
    expect(
      src,
      "a substring test is how the hostname check was bypassed",
    ).not.toMatch(/\/127\\\.0\\\.0\\\.1\|localhost\/\.test/);
  });

  it("and reuses the one loopback guard rather than a second spelling", () => {
    const env = read(LOCAL_ENV_SRC);
    expect(env).toMatch(/export \{ isLoopbackUrl \} from "\.\.\/\.\.\/lib\/net\/loopback"/);
    expect(
      env,
      "local-env must not carry its own copy any more",
    ).not.toMatch(/export function isLoopbackUrl/);
  });

  it("the machine and mode controls freeze with the host's unresolved save", () => {
    const src = read(PANEL_SRC);
    expect(
      src,
      "the freeze must come from EITHER save path",
    ).toMatch(/const identityFrozen = settingDraftFrozen \|\| revisionUnresolved/);
    expect(src).toMatch(/\(selectable\.length === 0 && !legacyMachine\) \|\|\s*selectionPending \|\|\s*identityFrozen/);
    expect(src).toMatch(/disabled=\{selectionPending \|\| identityFrozen\}/);
  });

  it("a rejected selection write is SETTLED as a failure, not dropped", () => {
    const src = read(PANEL_SRC);
    const catches = src.match(/\} catch(?: \(cause\))? \{[\s\S]{0,900}?write = \{\s*ok: false,/g) ?? [];
    expect(
      catches.length,
      "both selection writers must settle a rejection as a failed write",
    ).toBe(2);
  });

  it("the contract keeps requiredness, and the command enforces it", () => {
    const sql = read(MIGRATION_SRC);
    expect(sql).toMatch(/optional boolean not null default false/);
    expect(sql).toMatch(/coalesce\(\(v_item->>'optional'\)::boolean, false\)/);
    expect(sql).toMatch(/and not f\.optional/);
    expect(sql).toMatch(/This capture is missing a required field for mode/);
  });

  it("the revision sequence is scoped to the whole setup identity", () => {
    const sql = read(MIGRATION_SRC);
    expect(sql).toMatch(
      /select coalesce\(max\(c\.revision\), 0\) \+ 1[\s\S]{0,400}?and c\.studio_machine_id = p_studio_machine_id[\s\S]{0,200}?and c\.mode_key = v_mode;/,
    );
    expect(sql).toMatch(
      /constraint treatment_setup_captures_revision_uniq\s*\n\s*unique \(\s*\n\s*session_block_id, studio_machine_id, machine_profile_id,/,
    );
  });

  it("what is recorded is RE-READ after a save, so the seed is never stale", () => {
    const src = read(CONN_SRC);
    expect(src).toMatch(
      /if \(out\.ok\) \{[\s\S]{0,2200}?await mod\.readingsForBlockAction\(\{[\s\S]{0,200}?blockId: input\.blockId,/,
    );
    expect(src).toMatch(/recordedSetup: fresh\.readings,[\s\S]{0,80}?recordedSetupUnavailable: false,/);
  });

  it("and a failed refresh does not fail the save that already committed", () => {
    const src = read(CONN_SRC);
    expect(src).toMatch(/: prev\s*: prev,\s*\);[\s\S]{0,900}?setRefreshFailedAfterSave\(!fresh\.ok && !fresh\.refused\);/);
    expect(src, "a failed refresh must not mark the surface unavailable any more").not.toMatch(/\.\.\.prev, recordedSetupUnavailable: true/);
    expect(
      src,
      "a thrown refresh must also become a failure, not an exception",
    ).toMatch(/\} catch \{\s*fresh = \{ ok: false \};/);
  });

  it("an UNAVAILABLE identity read refuses to drive a write at all", () => {
    const panel = read(PANEL_SRC);
    expect(panel).toMatch(
      /blockId && recordAndCount && mode && !recordedSetupUnavailable \?/,
    );
  });

  it("the re-seed moves ALL THREE derived values, not just the groups", () => {
    const entry = read(ENTRY_SRC);
    expect(entry).toMatch(/const reseedFromRecord = \(\) => \{/);
    const at = entry.indexOf("const reseedFromRecord = () => {");
    const body = entry.slice(at, entry.indexOf("\n  };", at));
    expect(body, "the re-seed does not set the draft").toMatch(
      /setGroups\(seeded\)/,
    );
    expect(body, "the re-seed leaves the ordinal behind").toMatch(
      /setGroupOrdinal\(/,
    );
    expect(body, "the re-seed leaves the staleness baseline behind").toMatch(
      /setExpectedGroupKeys\(/,
    );
    expect(body).toMatch(/Math\.max\(prev, highestOrdinal\(seeded\)\)/);
    expect(entry).toMatch(/reseedFromRecord\(\);/);
    expect(
      entry,
      "the next capture sets the draft directly again, so the siblings can drift",
    ).not.toMatch(/setGroups\(\s*groupsFromRecorded/);
  });

  it("and the recorded key set is projected ONCE, not spelled twice", () => {
    const entry = read(ENTRY_SRC);
    expect(entry).toMatch(/function recordedKeysOf\(/);
    const uses = entry.match(/recordedKeysOf\(recordedGroups\)/g) ?? [];
    expect(
      uses.length,
      "the mount and the re-seed must share one projection",
    ).toBe(2);
  });

  it("the SEED SOURCES are enumerated, and every one is current", () => {
    const entry = read(ENTRY_SRC);
    const fromRecord = entry.match(/groupsFromRecorded\(recordedGroups, \{/g) ?? [];
    expect(
      fromRecord.length,
      "the mount and the next capture must seed from the same place",
    ).toBe(2);
    expect(
      entry,
      "the retired within-mount source is back, carrying placeholders forward",
    ).not.toMatch(/clearedForNextCapture/);
    const seeds = entry.match(/useState<SettingGroupDraft\[\]>\(/g) ?? [];
    expect(seeds.length, "the draft has exactly one initializer").toBe(1);
  });

  it("contract equality includes requiredness", () => {
    const sql = read(MIGRATION_SRC);
    expect(
      (sql.match(/coalesce\(\(f->>'optional'\)::boolean, false\) as optional/g) ?? [])
        .length,
      "both incoming projections must carry optional",
    ).toBe(2);
    expect(
      (sql.match(/c\.quantity, c\.optional/g) ?? []).length,
      "both published projections must carry optional",
    ).toBe(2);
  });

  it("an unresolved REVISION save freezes the identity controls too", () => {
    const entry = read(ENTRY_SRC);
    expect(entry, "the entry writes the transport hold to the registry").toMatch(/unresolved: transportHold/);

    const panel = read(PANEL_SRC);
    expect(panel).toMatch(/const identityFrozen = settingDraftFrozen \|\| revisionUnresolved/);
  });

  it("and the two save paths stay separate flags, combined at use", () => {
    const panel = read(PANEL_SRC);
    expect(panel).toMatch(/anyUnresolved: revisionUnresolved\s*\} = useDraftView\(\)/);
    expect(panel).toMatch(/settingDraftFrozen = false,/);
  });

  it("the recorded read reports FAILURE, instead of returning an empty list", () => {
    const src = read(SETUP_ACTIONS_SRC);
    const union = src.match(
      /export type ReadingsRead =([\s\S]*?\|\s*\{ ok: false; refused\?: \"access\" \| \"unavailable\" \};)/,
    );
    expect(
      union,
      "no discriminated ReadingsRead with an `{ ok: false }` arm was found — either it is gone, or this guard is blind",
    ).toBeTruthy();
    expect(union![1], "the success arm must carry the readings").toMatch(
      /ok: true;[\s\S]*readings: RecordedReading\[\]/,
    );
    expect(
      union![1],
      "the failure arm must not carry readings — that is the conflation itself",
    ).not.toMatch(/ok: false;[^}]*readings/);

    expect(src).toMatch(/if \(!got\.ok\) return got\.refused \? \{ ok: false, refused: got\.refused \} : \{ ok: false \};/);
    expect(src).toMatch(/if \(!scope\) return \{ ok: false, refused: "access" \};/);
  });

  it("a failed GUIDANCE read is distinguishable from no previous treatment", () => {
    const actions = read(SETUP_ACTIONS_SRC);
    expect(actions).toMatch(/const priorSetupUnavailable = !prior\.ok;/);
    const prior = read(PRIOR_SRC);
    expect(prior).toMatch(/data-testid="machine-prior-setup-unavailable"/);
    expect(
      prior,
      "the failure branch must be checked BEFORE the empty case",
    ).toMatch(/if \(unavailable\) \{[\s\S]{0,900}?if \(readings\.length === 0\) return null;/);
    const panel = read(PANEL_SRC);
    expect(panel).toMatch(/unavailable=\{priorSetupUnavailable\}/);
  });

  it("the machine opener keeps the 44px touch floor", () => {
    const src = read(CONN_SRC);
    expect(src).toMatch(/<Button[\s\S]{0,260}data-testid="machine-first-open"/);
    expect(
      src,
      "a hand-rolled className is how the floor was lost the first two times",
    ).not.toMatch(/text-xs[^"]*py-1\.5[^"]*"\s*\n\s*data-testid="machine-first-open"/);
  });

  it("the ENTRY form does NOT reset the monotonic group ordinal", () => {
    const src = read(ENTRY_SRC);
    expect(src).not.toMatch(/setGroupOrdinal\(1\)/);
  });

  it("and the reset is REACHABLE when nothing is chosen, not nested in the chosen arm", () => {
    const src = read(PANEL_SRC);
    const reset = src.indexOf("<MachineSettingDraftReset");
    const branch = src.indexOf("{selectable.length === 0 && !chosen ? (");
    const chosenArm = src.indexOf('data-testid="machine-chosen"');

    expect(reset, "the reset must exist").toBeGreaterThan(-1);
    expect(branch, "the panel's three-way branch must be findable").toBeGreaterThan(-1);
    expect(
      reset,
      "the reset is inside the branch, so clearing the machine unmounts it",
    ).toBeLessThan(branch);
    expect(
      reset,
      "the reset is inside the chosen-machine arm and cannot fire on a clear",
    ).toBeLessThan(chosenArm);
    expect(src.match(/<MachineSettingDraftReset/g) ?? []).toHaveLength(1);
  });

  it("the reset hands up NULL, not an empty draft with an invented identity", () => {
    const src = read(DRAFT_SRC);
    const reset = src.slice(src.indexOf("export function MachineSettingDraftReset"));
    expect(reset).toMatch(/onSettingDraft\(null\)/);
    expect(reset).toMatch(/return null;/);
  });

  it("the reset renders nothing at all", () => {
    const html = renderToStaticMarkup(
      createElement(MachineSettingDraftReset, { onSettingDraft: () => {} }),
    );
    expect(html).toBe("");
  });
});

describe("every block/capture consumer is bound to the authorized route", () => {
  const read = (rel: string) =>
    readFileSync(nodePath.resolve(__dirname, "../..", rel), "utf8");

  const MODULES = [
    "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
    "lib/machines/machine-queries.ts",
  ];

  function exportedFunctions(src: string): Array<{ name: string; body: string }> {
    const out: Array<{ name: string; body: string }> = [];
    const parts = src.split(/\n(?=export )/);
    for (const part of parts) {
      const m = /^export (?:async )?function (\w+)/.exec(part);
      if (m) out.push({ name: m[1]!, body: part });
    }
    return out;
  }

  const TAKES_ID = /\b(blockId|captureId)\b/;

  const BINDS = [
    /\.eq\("session_id", sessionId\)/,
    /p_session_id/,
    /sessionId:\s*input\.sessionId/,
    /readingsForBlock\(db, input\.blockId, input\.sessionId\)/,
    /\.eq\("session_blocks\.session_id", sessionId\)/,
  ];

  it("discovers the consumers, so this test cannot be silently empty", () => {
    const found: string[] = [];
    for (const rel of MODULES) {
      for (const fn of exportedFunctions(read(rel))) {
        if (TAKES_ID.test(fn.body)) found.push(fn.name);
      }
    }
    expect(found).toContain("loadMachineSetupContext");
    expect(found).toContain("readingsForBlockAction");
    expect(found).toContain("readingsForBlock");
    expect(found.length, "the discovery stopped finding consumers").toBeGreaterThanOrEqual(6);
  });

  it("and every one of them binds the id in a query", () => {
    const unbound: string[] = [];
    for (const rel of MODULES) {
      for (const fn of exportedFunctions(read(rel))) {
        if (!TAKES_ID.test(fn.body)) continue;
        if (!BINDS.some((re) => re.test(fn.body))) unbound.push(`${rel}: ${fn.name}`);
      }
    }
    expect(
      unbound,
      "a function takes a block or capture id without binding it to the route",
    ).toEqual([]);
  });
});

describe("a lost create answer keeps its key AND its identity", () => {
  const src = readFileSync(
    nodePath.join(process.cwd(), "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx"),
    "utf8",
  );
  it("the identity is snapshotted with the first attempt and the retry sends the snapshot, not the live draft", () => {
    expect(src).toMatch(/createAttemptRef\.current \?\?= \{ identity: identityDraftRef\.current, unresolved: false \}/);
    expect(src).toMatch(/const attemptIdentity = createAttemptRef\.current\.identity/);
    expect(src).toMatch(/machineIdentity: attemptIdentity/);
    expect(src).not.toMatch(/machineId: identityDraftRef\.current/);
  });
  it("a panel opened after the lost answer cannot overwrite the draft", () => {
    expect(src).toMatch(/if \(createAttemptRef\.current !== null\) return;\s*identityDraftRef\.current = choice;/);
  });
  it("a refusal after a lost answer keeps the key, freezes the form and says reload; only a first-attempt refusal drops it", () => {
    const m = src.match(/if \("unresolved" in res && res\.unresolved\) \{[\s\S]*?\n        \}\n      \}/)!;
    expect(m).not.toBeNull();
    const body = m[0];
    expect(body).toMatch(/else if \(createAttemptRef\.current\.unresolved\) \{[\s\S]*?CREATE_REFUSED_AFTER_LOST_ANSWER[\s\S]*?setSaveUnresolved\(true\)/);
    const keep = body.match(/else if \(createAttemptRef\.current\.unresolved\) \{[\s\S]*?\n        \} else \{/)![0];
    expect(keep).not.toMatch(/bareCreateKeyRef\.current = null/);
    expect(body).toMatch(/\} else \{[\s\S]*?bareCreateKeyRef\.current = null;[\s\S]*?createAttemptRef\.current = null/);
  });
  it("success drops both the key and the snapshot", () => {
    expect(src).toMatch(/bareCreateKeyRef\.current = null;\n      createAttemptRef\.current = null;/);
  });
});
