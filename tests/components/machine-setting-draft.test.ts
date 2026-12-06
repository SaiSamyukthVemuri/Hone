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
  channels: { count: 2, nativeLabel: "Probe", associationRequired: false, supportsDistinctSettingGroups: true },
  modes: [
    {
      key: "galvanic",
      nativeLabel: "Galvanic",
      stages: [],
      fields: [
        { key: "current", nativeLabel: "Current", unit: "µA", decimals: 0, scope: "per-channel", optional: false, editable: true, advisory: [] },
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
const raw = (rel: string) => readFileSync(nodePath.resolve(__dirname, "../..", rel), "utf8");
const read = (rel: string) => raw(rel).replace(/^\s*(\/\/|\*|\/\*).*$/gm, " ");
const DRAFT = "components/machines/machine-setting-draft.tsx";
const PANEL = "components/machines/machine-first-setup-panel.tsx";
const CONN = "components/machines/machine-first-setup-connected.tsx";
const FORM = "app/(app)/clients/[id]/sessions/[sessionId]/block-setup-form.tsx";
const ENTRY = "components/machines/machine-reading-entry.tsx";
const FIELDS = "components/machines/setting-draft-fields.tsx";
const PRIOR = "components/machines/machine-prior-setup.tsx";
const QUERIES = "lib/machines/machine-queries.ts";
const SAVE_ATTEMPT = "lib/machines/save-attempt.ts";
const MIGRATION = "supabase/migrations/0223_machine_inventory_and_setup_readings.sql";
const SYNTH = "lib/machines/synthetic-profile.ts";
const LOCAL_ENV = "e2e/helpers/local-env.ts";
const SETUP_ACTIONS = "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts";
const ACTIONS = "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts";
const EDIT_GUARD = /const editDraft = [^;]*\{\s*(\/\/[^\n]*\n\s*)*if \(frozen\) return;/;
type Pin = [string, string, Array<RegExp | string>, Array<RegExp | string>?, Array<[RegExp, number]>?];
const PINS: Pin[] = [
  ["reports the NEXT draft, not the current state", DRAFT, [/const report = \(\s*next: SettingGroupDraft\[\],/, /const next = f\(prev\);[\s\S]*?report\(next, live\);/]],
  ["assembles the groups so the host does not reimplement it", DRAFT, [/assembleGroupSubmissions\(fieldGroups, next\)/]],
  ["delegates WHY a draft blocks to the shared rule", DRAFT, [/draftBlocking\(profile, fieldGroups, next\)/], [/missing a required field/]],
  ["the PANEL renders it only when there is no block AND a host to carry it", PANEL, [/!blockId && onSettingDraft && mode \?/]],
  ["the PANEL supplies the identity, which the collector cannot know", PANEL, [/deviceId: chosen\.device\.deviceId/, /profileVersion: chosen\.profile\.version/, /modeKey: mode\.key/]],
  ["the WRAPPER forwards it — the step that made two features inert", CONN, [/onSettingDraft=\{onSettingDraft\}/]],
  ["the FORM supplies it ONLY in create mode", FORM, [/onSettingDraft=\{block \? undefined : onSettingDraftChanged\}/, /setMachineDraft\(next\)/]],
  ["the FORM refuses to save a half-finished draft", FORM, [/if \(machineDraft\?\.blocking\)/, /fail\(machineDraft\.blocking\)/]],
  [
    "the FORM OFFERS the retry, and keeps its key alive to make it safe",
    FORM,
    [/INITIAL_SAVE_UNRESOLVED/, /setSaveUnresolved\(true\)/, /pendingSaveKey \?\? crypto\.randomUUID\(\)/, /prepareHandoff\(identity, chosen\.groups, \(\) => key\)/, /setPendingSaveKey\(null\)/],
    [/if \(saveUnresolved\) \{\s*setError/],
  ],
  ["the FORM computes the settings ONCE per attempt", FORM, [/const attachedSetup = machineSetupForSave\(\)/, /initialSetup: attachedSetup/], [], [[/machineSetupForSave\(\)/g, 1]]],
  [
    "the FORM mints the retry key ONCE, through prepareHandoff",
    FORM,
    [/prepareHandoff\(identity, chosen\.groups,/, /bareCreateKeyRef\.current \?\?= crypto\.randomUUID\(\)/],
    [],
    [[/randomUUID/g, 2]],
  ],
  ["the collector reports an EMPTY draft on mount", DRAFT, [/useEffect\(\(\) => \{[^]*?else onDraftChange\(\{ groups: \[\], blocking: null \}\);/]],
  [
    "the PANEL remounts the collector on any identity change",
    PANEL,
    [/!blockId && onSettingDraft && mode \?[\s\S]*key=\{`\$\{chosen\.device\.deviceId\}::\$\{chosen\.profile\.profileId\}::\$\{chosen\.profile\.version\}::\$\{mode\.key\}`\}/],
  ],
  [
    "the PANEL clears the host's draft when NO collector renders",
    PANEL,
    [/!blockId && onSettingDraft && !\(chosen && mode\) && \(/, /<MachineSettingDraftReset onSettingDraft=\{onSettingDraft\} \/>/],
  ],
  [
    "the ENTRY form's next capture keeps the prior group identities",
    ENTRY,
    [/reseedFromRecord\(\);/, /const reseedFromRecord = \(\) => \{/],
    [/setGroups\(firstGroup\(\)\)/, /setGroups\(clearedForNextCapture\)/],
  ],
  [
    "the ENTRY form SEEDS its draft from what is already recorded",
    ENTRY,
    [/useState<SettingGroupDraft\[\]>\(\(\) =>\s*groupsFromRecorded\(/, /groupsFromRecorded\(recordedGroups, \{/],
    [/useState<SettingGroupDraft\[\]>\(firstGroup\)/],
  ],
  ["the entry form's ordinal STARTS from that seed", ENTRY, [/useState\(\(\) => highestOrdinal\(groups\)\)/], [/const \[groupOrdinal, setGroupOrdinal\] = useState\(1\)/]],
  ["the PANEL actually forwards the recorded groups to it", PANEL, [/recordedGroups=\{recordedSetup\}/]],
  ["the ENTRY form freezes the draft while a save is unresolved", ENTRY, [/const frozen = !canEditDraft\(\s*save\s*,\s*pending\s*\)/, /frozen=\{frozen\}/]],
  ["and refuses the edit at the HANDLER, not only at the controls", ENTRY, [EDIT_GUARD]],
  ["the CREATE-MODE collector refuses the edit at its own handler", DRAFT, [EDIT_GUARD]],
  [
    "every draft control in the shared fields takes the freeze",
    FIELDS,
    [/(disabled=\{frozen\}[\s\S]*){3}/, /disabled=\{frozen\}[\s\S]{0,80}data-testid="setting-group-add"/, /data-testid="setting-draft-frozen"/],
  ],
  ["and the machine settings freeze with it, being the same payload (form)", FORM, [/settingDraftFrozen=\{draftFrozen\}/, /disabled=\{pending \|\| draftFrozen\}/]],
  ["and the machine settings freeze with it, being the same payload (panel)", PANEL, [/frozen=\{settingDraftFrozen\}/]],
  ["and the machine settings freeze with it, being the same payload (wrapper)", CONN, [/settingDraftFrozen=\{settingDraftFrozen\}/]],
  [
    "a stale selection write cannot overwrite a newer pick",
    PANEL,
    [/const selectionRequestRef = useRef\(0\)/],
    [],
    [[/const token = \+\+selectionRequestRef\.current;/g, 2], [/if \(token !== selectionRequestRef\.current\) return;/g, 2]],
  ],
  ["and the form already freezes on exactly that signal", FORM, [/if \("unresolved" in res && res\.unresolved\) \{[\s\S]*?setSaveUnresolved\(true\)/]],
  [
    "and the claim is OPTIONAL, so an older caller is not silently blocked, and only applies to a REVISE",
    SETUP_ACTIONS,
    [/expectedGroupKeys\?: string\[\];/, "if (input.expectedGroupKeys && groups.some((g) => g.groupKey !== null)) {"],
  ],
  [
    "the revision hold is RELEASED when the unavailable record unmounts the entry, which refuses to drive a write",
    PANEL,
    [/blockId && recordAndCount && mode && !recordedSetupUnavailable \?/],
    [/setRevisionUnresolved/],
  ],
  ["a TRANSPORT failure on the settings save is unknown, not refused (query)", QUERIES, [/unresolved: !isDefinitiveDatabaseAnswer\(error\)/]],
  ["a TRANSPORT failure on the settings save is unknown, not refused (action)", SETUP_ACTIONS, [/code: out\.unresolved \? "unknown" : "rejected"/]],
  ["a TRANSPORT failure on the settings save is unknown, not refused (attempt)", SAVE_ATTEMPT, [/if \(out\.code === "unknown"\) return \{ kind: "unknown" \};/]],
  ["a TRANSPORT failure on the settings save is unknown, not refused (entry)", ENTRY, [/outcomeFromRecordResult\(out, submissions\.length\)/]],
  ["and so is a transport failure on the INITIAL save", ACTIONS, [/if \(\(withSetup \|\| bareKey\) && !isDefinitiveDatabaseAnswer\(cmdErr\)\) \{[\s\S]{0,400}?unresolved: true as const/]],
  [
    "the post-save refresh brings the UNIT NAMES with it",
    SETUP_ACTIONS,
    [/return \{ ok: true, readings: got\.value, unitNames \};/, /await machinesByIds\(db, scope\.studioId, ids\)/, /if \(named\.ok\) for \(const m of named\.value\)/],
  ],
  ["and MERGES them, because the refresh only re-reads this block", CONN, [/unitNames: \{ \.\.\.prev\.unitNames, \.\.\.fresh\.unitNames \}/], [/unitNames: fresh\.unitNames\b/]],
  ["previous-treatment units go through the sentinel rule", PRIOR, [/recordedUnitLabel\(r\.nativeUnit\)/], [/\{r\.nativeUnit\}\s*\n/]],
  [
    "and the READ is bound too, which the finding did not name",
    SETUP_ACTIONS,
    [/export async function readingsForBlockAction\(input: \{[\s\S]{0,160}?clientId: string;[\s\S]{0,80}?sessionId: string;/],
    [/export async function readingsForBlockAction\(\s*blockId: string,\s*\)/],
  ],
  [
    "the panel supplies the route, and the collector does not",
    CONN,
    [/recordSetupSubmissionAction\(\{\s*\.\.\.input,\s*clientId,\s*sessionId,(\s*expectedUpdatedAt: blockVersion \?\? null,)?\s*\}\)/],
  ],
  [
    "selection writes are SERIALISED, not just de-duplicated on return",
    PANEL,
    [/const \[selectionPending, setSelectionPending\] = useState\(false\)/, /disabled=\{[\s\S]{0,80}?selectionPending/, /selectionPending \|\| [\s\S]*selectionPending \|\| /],
    [],
    [[/setSelectionPending\(true\)/g, 2], [/setSelectionPending\(false\)/g, 2], [/\} finally \{\s*(\/\/[^\n]*\n\s*)*setSelectionPending\(false\);/g, 2]],
  ],
  [
    "the recorded-reading READ binds the block to the session in a query",
    QUERIES,
    [
      /export async function readingsForBlock\([\s\S]{0,2600}?sessionId: string,\s*\n[\s\S]{0,300}?\):/,
      /db\.rpc\("setup_readings_for_block", \{\s*p_block_id: blockId,\s*p_session_id: sessionId,\s*\}\)/,
    ],
  ],
  ["the synthetic-profile gate parses the hostname instead of searching it", SYNTH, [/return isLoopbackUrl\(url\)/], [/\/127\\\.0\\\.0\\\.1\|localhost\/\.test/]],
  ["and reuses the one loopback guard rather than a second spelling", LOCAL_ENV, [/export \{ isLoopbackUrl \} from "\.\.\/\.\.\/lib\/net\/loopback"/], [/export function isLoopbackUrl/]],
  [
    "the machine and mode controls freeze with the host's unresolved save",
    PANEL,
    [
      /const identityFrozen = settingDraftFrozen \|\| revisionUnresolved/,
      /\(selectable\.length === 0 && !legacyMachine\) \|\|\s*selectionPending \|\|\s*identityFrozen/,
      /disabled=\{selectionPending \|\| identityFrozen\}/,
    ],
  ],
  ["a rejected selection write is SETTLED as a failure, not dropped", PANEL, [], [], [[/\} catch(?: \(cause\))? \{[\s\S]{0,900}?write = \{\s*ok: false,/g, 2]]],
  [
    "the contract keeps requiredness, and the command enforces it",
    MIGRATION,
    [/optional boolean not null default false/, /coalesce\(\(v_item->>'optional'\)::boolean, false\)/, /and not f\.optional/, /This capture is missing a required field for mode/],
  ],
  [
    "the revision sequence is scoped to the whole setup identity",
    MIGRATION,
    [
      /select coalesce\(max\(c\.revision\), 0\) \+ 1[\s\S]{0,400}?and c\.studio_machine_id = p_studio_machine_id[\s\S]{0,200}?and c\.mode_key = v_mode;/,
      /constraint treatment_setup_captures_revision_uniq\s*\n\s*unique \(\s*\n\s*session_block_id, studio_machine_id, machine_profile_id,/,
    ],
  ],
  [
    "what is recorded is RE-READ after a save, so the seed is never stale",
    CONN,
    [/if \(out\.ok\) \{[\s\S]{0,2200}?await mod\.readingsForBlockAction\(\{[\s\S]{0,200}?blockId: input\.blockId,/, /recordedSetup: fresh\.readings,[\s\S]{0,80}?recordedSetupUnavailable: false,/],
  ],
  [
    "and a failed refresh does not fail the save that already committed",
    CONN,
    [/: prev\s*: prev,\s*\);[\s\S]{0,900}?setRefreshFailedAfterSave\(!fresh\.ok && !fresh\.refused\);/, /\} catch \{\s*fresh = \{ ok: false \};/],
    [/\.\.\.prev, recordedSetupUnavailable: true/],
  ],
  ["and the recorded key set is projected ONCE, not spelled twice", ENTRY, [/function recordedKeysOf\(/], [], [[/recordedKeysOf\(recordedGroups\)/g, 2]]],
  ["the SEED SOURCES are enumerated, and every one is current", ENTRY, [], [/clearedForNextCapture/], [[/groupsFromRecorded\(recordedGroups, \{/g, 2], [/useState<SettingGroupDraft\[\]>\(/g, 1]]],
  ["contract equality includes requiredness", MIGRATION, [], [], [[/coalesce\(\(f->>'optional'\)::boolean, false\) as optional/g, 2], [/c\.quantity, c\.optional/g, 2]]],
  ["and the two save paths stay separate flags, combined at use", PANEL, [/anyUnresolved: revisionUnresolved\s*\} = useDraftView\(\)/, /settingDraftFrozen = false,/]],
  [
    "a failed GUIDANCE read is distinguishable from no previous treatment (prior)",
    PRIOR,
    [/data-testid="machine-prior-setup-unavailable"/, /if \(unavailable\) \{[\s\S]{0,900}?if \(readings\.length === 0\) return null;/],
  ],
  ["a failed GUIDANCE read is distinguishable from no previous treatment (action)", SETUP_ACTIONS, [/const priorSetupUnavailable = !prior\.ok;/]],
  ["a failed GUIDANCE read is distinguishable from no previous treatment (panel)", PANEL, [/unavailable=\{priorSetupUnavailable\}/]],
  ["the machine opener keeps the 44px touch floor", CONN, [/<Button[\s\S]{0,260}data-testid="machine-first-open"/], [/text-xs[^"]*py-1\.5[^"]*"\s*\n\s*data-testid="machine-first-open"/]],
  ["the ENTRY form does NOT reset the monotonic group ordinal", ENTRY, [], [/setGroupOrdinal\(1\)/]],
  [
    "the reset hands up NULL, not an empty draft with an invented identity",
    DRAFT,
    [/export function MachineSettingDraftReset[\s\S]*onSettingDraft\(null\)/, /export function MachineSettingDraftReset[\s\S]*return null;/],
  ],
];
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
  it("the reset renders nothing at all", () => {
    expect(renderToStaticMarkup(createElement(MachineSettingDraftReset, { onSettingDraft: () => {} }))).toBe("");
  });
});
describe("the machine-setting handoff, pinned on source", () => {
  it.each(PINS)("%s", (_name, file, has, hasNot = [], counts = []) => {
    const src = read(file);
    for (const re of has) expect(src).toMatch(re);
    for (const re of hasNot) expect(src).not.toMatch(re);
    for (const [re, n] of counts) expect(src.match(re) ?? [], `${re}`).toHaveLength(n);
  });
  it("the FORM keeps the key through a draft change ONLY while unresolved", () => {
    const drop = read(FORM).match(/if \(([^)]*)\) setPendingSaveKey\(null\)/);
    expect(drop, "the draft-change drop site was not found").toBeTruthy();
    expect(drop![1]).toContain("!saveUnresolved");
    expect(drop![1]).toContain("!resumeOwnsKey");
  });
  it("reports on MOUNT ONLY, not on every render", () => {
    const src = read(DRAFT);
    const at = src.indexOf("onDraftChange({ groups: [], blocking: null })");
    expect(at, "the collector's mount report must be findable").toBeGreaterThan(-1);
    const deps = /\}, (\[[^\]]*\])\);/.exec(src.slice(at));
    expect(deps, "the effect's dependency list must be findable").not.toBeNull();
    expect(deps![1], "a non-empty dependency list clears live typing").toBe("[]");
  });
  it("the ENTRY reports the TRANSPORT hold, not the whole freeze, while its own fields stay frozen", () => {
    const src = read(ENTRY);
    expect(src).toMatch(/useReportDraft\(\{ draft: hasDraft, unresolved: transportHold \}\)/);
    expect(src).not.toMatch(/unresolved: frozen\b/);
    expect(src).not.toMatch(/unresolved: save\.unresolved/);
    const hold = assignedExpression(src, "transportHold");
    expect(hold, "an acknowledged save still holds the host's controls").not.toMatch(/recorded|canEditDraft/);
    expect(hold, "the reported hold misses the in-flight window").toContain("pending");
    expect(hold, "the reported hold misses an unknown outcome").toContain("save.unresolved");
    expect(assignedExpression(src, "frozen")).toMatch(/canEditDraft\(/);
  });
  it("the INITIAL save freezes its payload at the setter", () => {
    const src = read(FORM);
    const frozenExpr = assignedExpression(src, "draftFrozen");
    expect(frozenExpr, "the freeze does not cover the request's own duration").toContain("pending");
    expect(frozenExpr, "the freeze does not cover the unresolved aftermath").toContain("saveUnresolved");
    expect(src).toMatch(/const setDraft: typeof setDraftRaw = \(\.\.\.args\) => \{\s*if \(draftFrozen\) return;/);
    expect(src.match(/setDraftRaw\(/g) ?? [], "something bypasses the frozen setter").toHaveLength(1);
  });
  it("a post-commit read failure is reported as UNRESOLVED, not as a failure", () => {
    const src = read(ACTIONS);
    const i = src.indexOf("if (blockReadErr || !blockRow)");
    expect(i, "the read-back failure branch is gone").toBeGreaterThan(-1);
    const j = src.indexOf("const block = blockRow as SessionBlock", i);
    expect(j, "the end of the branch is gone").toBeGreaterThan(i);
    expect(src.slice(i, j)).toMatch(/return unresolvableResponse\(\);/);
    const helper = src.slice(src.indexOf("const unresolvableResponse"), src.indexOf("const createdBlockId"));
    expect(helper, "the shared outcome is gone").toMatch(/withSetup/);
    expect(helper).toMatch(/unresolved: true as const,/);
    expect(helper).toMatch(/error: INITIAL_SAVE_UNRESOLVED,/);
  });
  it("the stale-group refusal REACHES the action, hop by hop", () => {
    const entry = read(ENTRY);
    expect(entry, "1/3 the entry does not capture the recorded set").toMatch(/const \[expectedGroupKeys, setExpectedGroupKeys\] = useState<string\[\]>\(\(\) =>/);
    expect(entry, "2/3 the captured set never leaves the entry").toMatch(/idempotencyKey: key,\s*groups: submissions,\s*expectedGroupKeys,/);
    const actions = read(SETUP_ACTIONS);
    expect(actions, "3/3 the comparison is not the condition that refuses").toMatch(
      /if \(recordedGroupsMoved\(input\.expectedGroupKeys, seen\)\) \{\s*return \{ ok: false, code: "rejected", error: SETUP_GROUPS_MOVED \};\s*\}/,
    );
    const i = actions.indexOf("recordedGroupsMoved(input.expectedGroupKeys");
    const j = actions.indexOf("const out = await recordSetupSubmission(db, {");
    expect(i, "3/3 the comparison happens AFTER the write, which is no guard at all").toBeLessThan(j);
  });
  it("and a FAILED read of the recorded groups refuses, rather than skipping the guard", () => {
    const actions = read(SETUP_ACTIONS);
    const i = actions.indexOf("if (input.expectedGroupKeys && groups.some((g) => g.groupKey !== null)) {");
    expect(i, "the staleness block is gone").toBeGreaterThan(-1);
    const block = actions.slice(i, actions.indexOf("const out = await recordSetupSubmission", i));
    expect(block).toMatch(/if \(!current\.ok\) \{\s*return \{ ok: false, code: "rejected", error: SETUP_GROUPS_MOVED \};\s*\}/);
  });
  it("a malformed CREATE success is unresolved, exactly like the read-back failure", () => {
    const src = read(ACTIONS);
    const i = src.indexOf("if (!createdBlockId)");
    expect(i, "the malformed-success branch is gone").toBeGreaterThan(-1);
    const j = src.indexOf("const { data: blockRow", i);
    expect(j, "the read-back that bounds this branch is gone").toBeGreaterThan(i);
    expect(src.slice(i, j)).toMatch(/return unresolvableResponse\(\);/);
  });
  it("a PRE-WRITE lineage refusal on the CREATE path is rejected, not unresolved", () => {
    const src = read(ACTIONS);
    const i = src.indexOf("export async function createTreatmentAreaWithEntryAction");
    expect(i, "the create action is gone").toBeGreaterThan(-1);
    const after = src.slice(i);
    const body = after.slice(0, after.indexOf("export async function", 1));
    expect(body).toMatch(/catch \(cause\) \{[\s\S]{0,400}?cause instanceof SessionLineageError/);
    const lineage = /cause instanceof SessionLineageError\) \{\s*return \{([\s\S]{0,400}?)\};/.exec(body);
    expect(lineage, "the lineage refusal's result was not found").toBeTruthy();
    expect(lineage![1]).toContain("ok: false");
    expect(lineage![1], "a pre-write refusal was reported as possibly-committed").not.toContain("unresolved");
    expect(body, "a non-lineage throw is swallowed, which would eat Next's redirect").toMatch(/throw cause;/);
  });
  it("a PRE-WRITE lineage refusal is rejected, not unresolved", () => {
    const src = read(SETUP_ACTIONS);
    expect(src).toMatch(/catch \(e\) \{[\s\S]{0,400}?e instanceof SessionLineageError/);
    expect(src).toMatch(/e instanceof SessionLineageError[\s\S]{0,300}?code: "rejected"/);
    expect(src, "an unrecognised failure must keep its throw").toMatch(/catch \(e\) \{[\s\S]{0,700}?throw e;\s*\}/);
  });
  it("the owners of \"a save is unresolved\" are ENUMERATED, so a fourth is loud", () => {
    const found: string[] = [];
    for (const src of [FORM, PANEL, CONN, ENTRY]) {
      for (const m of read(src).matchAll(/const \[(\w*[Uu]nresolved)\s*,\s*set\w+\]\s*=\s*useState/g)) {
        found.push(`${src}:${m[1]}`);
      }
    }
    expect(
      found,
      "the set of components owning unresolved-save state changed. A new owner must be read by EVERY dismiss and identity control, or it is the round-20 defect again — and if the single-owner refactor has landed, this census should be deleted rather than extended",
    ).toEqual([`${FORM}:saveUnresolved`]);
  });
  it("DISMISSAL is frozen on the create AND the revision save, and Save stays the recovery", () => {
    const form = read(FORM);
    const cancel = form.match(/disabled=\{([^}]*)\}\s*\n\s*data-testid="cancel-treatment-area"/);
    expect(cancel, "the Cancel button's disabled expression was not found — this guard would be blind").toBeTruthy();
    expect(cancel![1], "Cancel must observe the create-mode save").toMatch(/saveUnresolved/);
    expect(cancel![1], "Cancel must observe the panel's REVISION save as well").toMatch(/revisionUnresolved/);
    expect(form).toMatch(/const revisionUnresolved = draftRegistry\.view\.anyUnresolved;/);
    expect(form).not.toMatch(/setRevisionUnresolved/);
    const save = form.match(/onClick=\{submit\}\s*\n\s*disabled=\{([^}]*)\}/);
    expect(save, "the Save button's disabled expression was not found").toBeTruthy();
    expect(save![1], "Save must stay live through every CREATE-mode unresolved state").not.toMatch(/saveUnresolved|[Ff]rozen/);
    expect(save![1], "Save must be held while a machine REVISION is unresolved").toMatch(/revisionUnresolved/);
  });
  it("and the panel's revision state REACHES the host through the registry, not through props", () => {
    const entry = read(ENTRY);
    const panel = read(PANEL);
    expect(panel, "2/3 the panel reads the derived view").toMatch(/anyUnresolved: revisionUnresolved\s*\} = useDraftView\(\)/);
    for (const [name, text] of [["connector", read(CONN)], ["panel", panel], ["entry", entry]] as const) {
      expect(text, `${name} no longer takes a draft/hold callback`).not.toMatch(/onRevisionUnresolved|onRevisionDraft|onUnresolvedChange/);
    }
    expect(entry, "the entry takes no draft callback").not.toMatch(/onDraftChange/);
    expect(read(CONN), "the connector takes no draft callback").not.toMatch(/onDraftChange/);
  });
  it("EVERY relayed failure on the recorder path carries the outcome code", () => {
    const relayedFailures = (text: string): string[] =>
      [...text.matchAll(/\{[^{}]*ok:\s*false[^{}]*\}/gs)].map((m) => m[0]).filter((f) => /\bout\./.test(f));
    const conn = read(CONN);
    expect(conn, "the connector must delegate the relay, not rebuild it inline").toMatch(/return relayRecordResult\(out\);/);
    const relayStart = conn.indexOf("export function relayRecordResult");
    const relayEnd = conn.indexOf("export function MachineFirstSetupConnected");
    expect(relayStart >= 0 && relayEnd > relayStart, "relayRecordResult was not found above the component").toBe(true);
    let checked = 0;
    for (const text of [conn.slice(relayStart, relayEnd), read(SETUP_ACTIONS)]) {
      for (const failure of relayedFailures(text)) {
        checked += 1;
        expect(failure.replace(/\s+/g, " "), "a failure is relayed without its code").toMatch(/code/);
      }
    }
    expect(checked, "fewer relayed failures were found than the recorder path has").toBeGreaterThan(1);
  });
  const SAVE_DISABLED_ALLOWED = ["pending", "resume", "state", "resumeChoicePending", "resumedNeedsSettings", "resumedUnconfirmed", "revisionUnresolved", "identityWritePending", "multiplexLoad"];
  const saveDisabledIdentifiers = (expr: string) => {
    const code = expr.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "").replace(/"[^"]*"|'[^']*'/g, "");
    return [...new Set(code.match(/[A-Za-z_]\w*/g) ?? [])].filter((id) => !["true", "false", "null", "undefined"].includes(id));
  };
  it("the host Save observes ONLY a listed set of flags (R1: create-mode flags are listed positively)", () => {
    const save = read(FORM).match(/onClick=\{submit\}\s*\n\s*disabled=\{([\s\S]*?)\}\s*\n\s*data-testid="save-treatment-area"/);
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
    const form = stripComments(read(FORM));
    const at = form.indexOf("<MachineFirstSetupConnected");
    expect(at, "the connected panel is no longer rendered by the form").toBeGreaterThan(-1);
    expect(form.slice(Math.max(0, at - 200), at).trimEnd(), "the connected panel is rendered under a condition").not.toMatch(/(&&|\?|:)\s*\(?$/);
  });
  it("the connected wrapper never clears its context after the first load (R2)", () => {
    const conn = stripComments(read(CONN));
    expect(conn, "the wrapper can null its context, which unmounts the panel").not.toMatch(/setCtx\(\s*(null|\(\)\s*=>\s*null)\s*\)/);
    expect(conn, "the wrapper's own reset path is gone - this guard would be blind").toMatch(/setCtx\(/);
  });
  it("the setup WRITE actions are bound to the authorized route", () => {
    const src = read(SETUP_ACTIONS);
    for (const fn of ["recordReadingsAction", "recordSetupSubmissionAction", "readingsForBlockAction"]) {
      const at = src.indexOf(`export async function ${fn}(`);
      expect(at, `${fn} is not in the actions file`).toBeGreaterThan(-1);
      const next = src.indexOf("\nexport async function ", at + 1);
      const body = src.slice(at, next === -1 ? undefined : next);
      expect(body, `${fn} must authorize the route`).toMatch(/await assertSessionForClient\(scope\.studioId, input\.clientId, input\.sessionId\)/);
    }
  });
  it("every read call site passes the authorized session with the block", () => {
    const calls = read(SETUP_ACTIONS).match(/readingsForBlock\(db, [^)]*\)/g) ?? [];
    expect(calls.length, "no reads found — the guard is looking at nothing").toBeGreaterThan(1);
    for (const call of calls) expect(call).toMatch(/readingsForBlock\(db, input\.blockId, input\.sessionId\)/);
  });
  it("the re-seed moves ALL THREE derived values, not just the groups", () => {
    const entry = read(ENTRY);
    const at = entry.indexOf("const reseedFromRecord = () => {");
    const body = entry.slice(at, entry.indexOf("\n  };", at));
    expect(body, "the re-seed does not set the draft").toMatch(/setGroups\(seeded\)/);
    expect(body, "the re-seed leaves the ordinal behind").toMatch(/setGroupOrdinal\(/);
    expect(body, "the re-seed leaves the staleness baseline behind").toMatch(/setExpectedGroupKeys\(/);
    expect(body).toMatch(/Math\.max\(prev, highestOrdinal\(seeded\)\)/);
    expect(entry, "the siblings can drift").not.toMatch(/setGroups\(\s*groupsFromRecorded/);
  });
  it("the recorded read reports FAILURE, instead of returning an empty list", () => {
    const src = read(SETUP_ACTIONS);
    const union = src.match(/export type ReadingsRead =([\s\S]*?\|\s*\{ ok: false; refused\?: \"access\" \| \"unavailable\" \};)/);
    expect(union, "no discriminated ReadingsRead with an `{ ok: false }` arm was found").toBeTruthy();
    expect(union![1], "the success arm must carry the readings").toMatch(/ok: true;[\s\S]*readings: RecordedReading\[\]/);
    expect(union![1], "the failure arm must not carry readings").not.toMatch(/ok: false;[^}]*readings/);
    expect(src).toMatch(/if \(!got\.ok\) return got\.refused \? \{ ok: false, refused: got\.refused \} : \{ ok: false \};/);
    expect(src).toMatch(/if \(!scope\) return \{ ok: false, refused: "access" \};/);
  });
  it("and the reset is REACHABLE when nothing is chosen, not nested in the chosen arm", () => {
    const src = read(PANEL);
    const reset = src.indexOf("<MachineSettingDraftReset");
    expect(reset, "the reset must exist").toBeGreaterThan(-1);
    expect(src.indexOf("{selectable.length === 0 && !chosen ? ("), "the panel's three-way branch must be findable").toBeGreaterThan(-1);
    expect(reset, "the reset is inside the branch").toBeLessThan(src.indexOf("{selectable.length === 0 && !chosen ? ("));
    expect(reset, "the reset is inside the chosen-machine arm").toBeLessThan(src.indexOf('data-testid="machine-chosen"'));
    expect(src.match(/<MachineSettingDraftReset/g) ?? []).toHaveLength(1);
  });
});
describe("every block/capture consumer is bound to the authorized route", () => {
  const TAKES_ID = /\b(blockId|captureId)\b/;
  const BINDS = [
    /\.eq\("session_id", sessionId\)/, /p_session_id/, /sessionId:\s*input\.sessionId/,
    /readingsForBlock\(db, input\.blockId, input\.sessionId\)/, /\.eq\("session_blocks\.session_id", sessionId\)/,
  ];
  const consumers = [SETUP_ACTIONS, QUERIES].flatMap((rel) =>
    raw(rel)
      .split(/\n(?=export )/)
      .map((body) => ({ rel, body, name: /^export (?:async )?function (\w+)/.exec(body)?.[1] }))
      .filter((fn) => fn.name && TAKES_ID.test(fn.body)),
  );
  it("discovers the consumers, so this test cannot be silently empty", () => {
    const found = consumers.map((fn) => fn.name);
    expect(found).toEqual(expect.arrayContaining(["loadMachineSetupContext", "readingsForBlockAction", "readingsForBlock"]));
    expect(found.length, "the discovery stopped finding consumers").toBeGreaterThanOrEqual(6);
  });
  it("and every one of them binds the id in a query", () => {
    const unbound = consumers.filter((fn) => !BINDS.some((re) => re.test(fn.body))).map((fn) => `${fn.rel}: ${fn.name}`);
    expect(unbound, "a function takes a block or capture id without binding it to the route").toEqual([]);
  });
});
describe("a lost create answer keeps its key AND its identity", () => {
  const src = raw(FORM);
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
