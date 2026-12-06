import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { SETUP_GROUPS_MOVED } from "@/lib/machines/pending-setup";
const SESSION = vi.hoisted(() => ({
  current: null as null | {
    practitioner: { id: string; role: string };
    studio: { id: string };
  },
}));
const DB = vi.hoisted(() => ({
  rows: [] as unknown[],
  rpcResult: null as unknown,
  rpcError: null as null | { message: string; code?: string },
  selectError: null as null | { message: string },
  rowsFor: {} as Record<string, unknown[]>,
  errorFor: {} as Record<string, { message: string }>,
  readSequence: [] as Array<{ message: string; code?: string } | null>,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
}));
const HISTORY = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => SESSION.current,
  studioHasLegacyMachineHistory: async () => HISTORY.value,
}));
const LINEAGE = vi.hoisted(() => ({
  calls: [] as Array<{ studioId: string; clientId: string; sessionId: string }>,
  throws: null as null | Error,
}));
vi.mock("@/lib/sessions/session-lineage", () => ({
  SessionLineageError: class SessionLineageError extends Error {},
  assertSessionForClient: async (
    studioId: string,
    clientId: string,
    sessionId: string,
  ) => {
    LINEAGE.calls.push({ studioId, clientId, sessionId });
    if (LINEAGE.throws) throw LINEAGE.throws;
  },
}));
const ROUTE = { clientId: "client-ana", sessionId: "session-1" };
vi.mock("server-only", () => ({}));
const ROLLOUT = vi.hoisted(() => ({ value: "on" as "on" | "off" | "error", reads: 0 }));
vi.mock("@/lib/rollouts/charting-rollout", async (orig) => {
  const real = await orig<typeof import("@/lib/rollouts/charting-rollout")>();
  return { ...real, readChartingRollout: async () => { ROLLOUT.reads += 1; return ROLLOUT.value; }, chartingRolloutFor: async () => ROLLOUT.value === "on" };
});
const CLIENT_LAST = vi.hoisted(() => ({ value: null as { profileId: string | null; deviceId: string | null; modeKey: string | null } | null }));
vi.mock("@/lib/sessions/client-last-machine", () => ({ readClientLastMachine: async () => CLIENT_LAST.value }));
const revalidatePathMock = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: revalidatePathMock }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      DB.calls.push({ fn, args });
      if (fn === "setup_readings_for_block") {
        const err = DB.readSequence.length > 0
          ? DB.readSequence.shift()!
          : (DB.errorFor.treatment_setup_readings ?? null);
        if (err) return { data: null, error: err };
        return { data: DB.rowsFor.treatment_setup_readings ?? [], error: null };
      }
      return { data: DB.rpcResult, error: DB.rpcError };
    },
    from: (table: string) => {
      if (table === "treatment_setup_submissions") {
        const err = DB.errorFor[table] ?? null;
        const limit = async () => ({ data: err ? null : (DB.rowsFor[table] ?? []), error: err });
        return { select: () => ({ eq: () => ({ eq: () => ({ eq: () => ({ limit }) }) }) }) };
      }
      const error = DB.errorFor[table] ?? DB.selectError;
      const rows = DB.rowsFor[table] ?? DB.rows;
      const result = async () => ({ data: error ? null : rows, error });
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              limit: async () => ({ data: (table === "session_blocks" || table === "studio_machines" ? DB.rowsFor[table] : undefined) ?? [{ id: "block-1" }], error: null }),
            }),
            is: () => ({ order: result }),
            order: () => ({ limit: result }),
            in: () => ({ limit: result }),
            maybeSingle: result,
            limit: result,
          }),
        }),
      };
    },
  }),
}));
const actions = await import(
  "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions"
);
const synthetic = await import("@/lib/machines/synthetic-profile");
const { ROLLOUT_UNAVAILABLE_MESSAGE } = await import("@/lib/rollouts/charting-rollout");
const readSource = (rel: string) =>
  readFileSync(path.resolve(__dirname, "../../..", rel), "utf8").replace(
    /^\s*(\/\/|\*|\/\*).*$/gm,
    " ",
  );
const SETUP_ACTIONS = "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts";
const CODE = readSource(SETUP_ACTIONS);
function signIn(studioId: string, practitionerId: string, role = "owner") {
  SESSION.current = {
    practitioner: { id: practitionerId, role },
    studio: { id: studioId },
  };
}
function stubSynthetic() {
  vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
}
const PUR_UNIT = "22222222-2222-4222-8222-222222222222";
const PUR_PROFILE = "dectro-apilus:xcell-pur";
const purUnitRow = (over: Record<string, unknown> = {}) => ({
  id: PUR_UNIT, studio_id: "studio-fett", machine_profile_id: PUR_PROFILE, machine_profile_version: 1,
  display_name: "Dectro xCell", installed_options: [], retired_at: null, ...over,
});
const SETUP_ROW = {
  session_block_id: "block-1",
  capture_id: "cap-1",
  revision: 1,
  studio_machine_id: "dev-1",
  machine_profile_id: "synthetic:demo-multineedle",
  machine_profile_version: 2,
  mode_key: "galvanic",
  group_key: "g1",
  channels: [],
  stage_key: null,
  field_key: "current",
  value_numeric: "120",
  absence_reason: null,
  native_unit: "µA",
  decimals: 0,
  observation_source: "practitioner-entered",
  recorded_at: "2026-10-15T10:00:00Z",
};
beforeEach(() => {
  HISTORY.value = false;
  ROLLOUT.reads = 0;
  SESSION.current = null;
  DB.rows = [];
  DB.rpcResult = null;
  CLIENT_LAST.value = null;
  DB.rpcError = null;
  DB.selectError = null;
  DB.rowsFor = {};
  DB.errorFor = {};
  DB.readSequence = [];
  DB.calls = [];
  LINEAGE.calls.length = 0;
  LINEAGE.throws = null;
});
afterEach(() => vi.unstubAllEnvs());
describe("ownership cannot be submitted, and the module stays out of the clinical record", () => {
  it("each write action takes only what is being written", () => {
    expect(actions.rememberMachineSelectionAction.length).toBe(1);
    expect(actions.registerMachineAction.length).toBe(1);
    expect(actions.recordReadingsAction.length).toBe(1);
    expect(actions.retireMachineAction.length).toBe(1);
  });
  it("no action reads an ownership field out of its own input", () => {
    for (const shape of ["choice", "input"]) {
      expect(CODE).not.toMatch(
        new RegExp(`${shape}\\.(studioId|practitionerId)`),
      );
    }
    expect(CODE).toContain("getCurrentPractitionerWithStudio");
  });
  it("the reading action sends no studio: the block determines it", () => {
    const body = CODE.slice(CODE.indexOf("export async function recordReadingsAction"));
    expect(body).not.toMatch(/p_studio_id/);
  });
  it("touches no clinical table directly", () => {
    for (const table of [
      "session_blocks",
      "electrolysis_entries",
      "laser_entries",
      "sessions",
      "clients",
      "treatment_setup_readings",
    ]) {
      expect(CODE, `must not select from ${table}`).not.toMatch(
        new RegExp(`\\.from\\(\\s*["'\`]${table}["'\`]`),
      );
    }
  });
  it("performs no raw DML, and invalidates the cache only after a stored identity write or settings submission", () => {
    expect(CODE).not.toMatch(/\.(insert|update|upsert|delete)\(/);
    const owners = [...CODE.matchAll(/revalidatePath\(/g)].map((m) => {
      const fn = CODE.lastIndexOf("export async function ", m.index);
      return CODE.slice(fn, fn + 80).match(/function (\w+)/)![1];
    });
    expect(owners).toEqual(["recordSetupSubmissionAction", "recordBlockMachineIdentityAction"].sort((a, b) => CODE.indexOf(a) - CODE.indexOf(b)));
  });
  it("reaches the database only through 0223's named commands", () => {
    const rpcs = [...CODE.matchAll(/rpc\("(\w+)"/g)].map((m) => m[1]);
    expect(rpcs).toEqual([]);
    expect(CODE).toContain("@/lib/machines/machine-queries");
  });
});
describe("identity comes from the session, per call", () => {
  it("an anonymous request gets no scope and nothing else either", async () => {
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.scope).toBeNull();
    expect(ctx.devices).toEqual([]);
    expect(ctx.catalogue).toEqual([]);
    expect(ctx.canManageMachines).toBe(false);
    expect(ctx.priorSetup).toEqual([]);
    expect(ctx.persistence.persisted).toBe(false);
  });
  it("an authenticated request gets ITS OWN scope, and switching identity switches it", async () => {
    signIn("studio-fett", "pract-owner-a");
    expect((await actions.loadMachineSetupContext(ROUTE)).scope).toEqual({
      studioId: "studio-fett",
      practitionerId: "pract-owner-a",
    });
    signIn("studio-two", "pract-b");
    expect((await actions.loadMachineSetupContext(ROUTE)).scope?.studioId).toBe("studio-two");
  });
  it.each([
    ["succeed: DATABASE persistence and an empty (not unreadable) studio", null, "database", /no machine registered yet/i],
    ["FAIL: NO persistence rather than claiming it", { message: "connection reset" }, "none", /do not add a\s+duplicate/i],
  ])("when the reads %s", async (_label, selectError, kind, reason) => {
    signIn("studio-fett", "pract-owner-a");
    DB.selectError = selectError;
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.persistence.kind).toBe(kind);
    expect(ctx.persistence.persisted).toBe(kind === "database");
    expect(ctx.inventoryReason).toMatch(reason);
  });
  it("only an owner may manage machines", async () => {
    signIn("studio-fett", "pract-owner-a", "practitioner");
    expect((await actions.loadMachineSetupContext(ROUTE)).canManageMachines).toBe(false);
    signIn("studio-fett", "pract-owner-a", "owner");
    expect((await actions.loadMachineSetupContext(ROUTE)).canManageMachines).toBe(true);
  });
});
describe("registration refuses a profile the server does not offer", () => {
  it("refuses an unauthenticated caller", async () => {
    expect(
      await actions.registerMachineAction({ profileId: "synthetic:demo-multineedle", displayName: "Room 1" }),
    ).toMatchObject({ ok: false, code: "unauthenticated" });
  });
  it("refuses a BLOCKED real profile, so no model is activated by registering it", async () => {
    signIn("studio-fett", "pract-owner-a");
    for (const id of [
      "silhouettone:evolution-st-350",
      "permanence-gemm:gemm-16",
      "dectro-apilus:xcell",
    ]) {
      const r = await actions.registerMachineAction({
        profileId: id,
        displayName: "Room 1",
      });
      expect(r.ok, `${id} must not be registerable`).toBe(false);
      if (!r.ok) expect(r.error).toMatch(/after its evidence review/i);
    }
    expect(DB.calls).toEqual([]);
  });
  it("refuses an invented profile id, and an empty or over-long name, before any write", async () => {
    signIn("studio-fett", "pract-owner-a");
    const attempts = [
      { profileId: "acme:whatever", displayName: "Room 1" },
      ...["", "   ", "x".repeat(81)].map((displayName) => ({ profileId: "synthetic:demo-multineedle", displayName })),
    ];
    for (const attempt of attempts) {
      expect((await actions.registerMachineAction(attempt)).ok).toBe(false);
    }
    expect(DB.calls).toEqual([]);
  });
  it("takes the contract VERSION from the server catalogue, never the client", () => {
    const body = CODE.slice(CODE.indexOf("export async function registerMachineAction"));
    expect(body).toContain("profileVersion: profile.version");
    expect(body).not.toMatch(/profileVersion: input\./);
  });
});
describe("the studio's one xCell: registration of the xCell Pur unit (HON-71)", () => {
  const published = (modes: string[]) => modes.map((m) => ({ mode_key: m, machine_profile_version: 1 }));
  const SENIOR_3G = published(["flash", "microflash", "multiplex", "blend", "omniblend", "multiblend", "electrolysis"]).map((r) => ({ ...r, machine_profile_version: 3 }));
  const registration = () => DB.calls.find((c) => c.fn === "register_studio_machine");
  const arrange = (contract: unknown[] = published(["multiplex"]), machines: unknown[] = []) => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = contract;
    DB.rowsFor.studio_machines = machines;
  };
  const register = (displayName = "Dectro xCell", profileId = PUR_PROFILE) =>
    actions.registerMachineAction({ profileId, displayName });
  beforeEach(() => { ROLLOUT.value = "on"; });
  it("registers it once its contract is published and the studio has none, under the FIXED name whatever was posted", async () => {
    arrange();
    DB.rpcResult = "33333333-3333-4333-8333-333333333333";
    const r = await register("Room 4 laser");
    expect(r).toMatchObject({ ok: true, machineId: "33333333-3333-4333-8333-333333333333" });
    expect(registration()?.args.p_display_name).toBe("Dectro xCell");
  });
  it.each([
    ["UNPUBLISHED stays unregisterable: no contract rows", (): void => arrange([]), /No published field contract/],
    ["a SECOND registration is refused with a clear message", (): void => arrange(published(["multiplex"]), [purUnitRow()]), /already has its xCell registered/],
    ["an unreadable inventory refuses too (it cannot be shown that none exists)", (): void => { arrange(); DB.errorFor.studio_machines = { message: "connection reset" }; }, null],
  ])("%s, and nothing is written", async (_label, arrangeCase, error) => {
    arrangeCase();
    const r = await register("xCell second room");
    expect(r.ok).toBe(false);
    if (!r.ok && error) expect(r.error).toMatch(error);
    expect(registration()).toBeUndefined();
  });
  it("another model is neither blocked by an existing xCell nor gated by the rollout, and keeps the name the owner typed", async () => {
    for (const v of ["on", "off"] as const) {
      arrange(SENIOR_3G, [purUnitRow()]);
      ROLLOUT.value = v;
      DB.calls = [];
      DB.rpcResult = "55555555-5555-4555-8555-555555555555";
      expect((await register("Room 2", "dectro-apilus:senior-3g")).ok, v).toBe(true);
      expect(registration()?.args.p_display_name, v).toBe("Room 2");
    }
  });
  it("RACE: two owner tabs both pass the inventory read; the second insert hits the unique name index and gets the same clear message", async () => {
    arrange();
    DB.rpcError = { message: 'duplicate key value violates unique constraint "studio_machines_studio_display_name_uniq"', code: "23505" };
    expect(await register()).toMatchObject({ ok: false, code: "rejected", error: "This studio already has its xCell registered." });
  });
  it.each([
    [{ message: 'duplicate key value violates unique constraint "some_other_uniq"', code: "23505" }, null],
    [{ message: 'duplicate key value violates unique constraint "studio_machines_studio_display_name_uniq"', code: "42501" }, null],
    [{ message: "already exists" }, null],
    [{ message: "Only the studio owner may register a machine.", code: "42501" }, /Only the studio owner/],
  ])("RACE: another database error %j is NOT disguised as 'already registered'", async (err, expected) => {
    arrange();
    DB.rpcError = err;
    const r = await register();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).not.toBe("This studio already has its xCell registered.");
    if (!r.ok && expected) expect(r.error).toMatch(expected);
  });
  it("ROLLOUT OFF: refused with the generic not-offered message, before any contract or inventory read, and nothing is written", async () => {
    for (const contract of [[], published(["multiplex"])]) {
      arrange(contract);
      ROLLOUT.value = "off";
      const r = await register();
      expect(r).toMatchObject({ ok: false, code: "rejected" });
      if (!r.ok) {
        expect(r.error).toMatch(/not offered yet/);
        expect(r.error).not.toMatch(/No published field contract|allowlist|studio/i);
      }
    }
    expect(registration()).toBeUndefined();
  });
  it("ROLLOUT READ FAILED: a retryable refusal that is NOT 'not offered', and nothing is written", async () => {
    arrange();
    ROLLOUT.value = "error";
    const r = await register();
    expect(r).toMatchObject({ ok: false, code: "unknown" });
    if (!r.ok) expect(r.error).toMatch(/try again/i);
    expect(registration()).toBeUndefined();
  });
  it("the studio the gate tests is the authenticated scope's, never a posted value", () => {
    const body = CODE.slice(CODE.indexOf("export async function registerMachineAction"));
    expect(body).toContain("xcellRegistrationState(scope.studioId)");
    expect(body).not.toMatch(/xcellRegistrationState\(input\./);
  });
});
describe("the prior-setup read is scoped to the ROUTE CLIENT, not the studio", () => {
  it("refuses rather than reading when the session is not this client's", async () => {
    signIn("studio-fett", "pract-owner-a");
    LINEAGE.throws = new Error("Session does not belong to this client.");
    await expect(
      actions.loadMachineSetupContext(ROUTE),
    ).rejects.toThrow(/does not belong to this client/);
  });
  it("AUTHORIZES the route client against the server-derived studio, then asks for THIS CLIENT's latest setup, by name, excluding the session being charted", async () => {
    signIn("studio-fett", "pract-owner-a");
    await actions.loadMachineSetupContext(ROUTE);
    expect(LINEAGE.calls).toEqual([{ studioId: "studio-fett", ...ROUTE }]);
    const call = DB.calls.find((c) => c.fn === "latest_setup_for_client");
    expect(
      call,
      "the prior setup must be read through the client-scoped function",
    ).toBeTruthy();
    expect(call!.args).toMatchObject({
      p_studio_id: "studio-fett",
      p_client_id: ROUTE.clientId,
      p_exclude_session_id: ROUTE.sessionId,
    });
  });
});
function synthDevice() {
  stubSynthetic();
  signIn("studio-fett", "pract-owner-a", "owner");
  DB.rows = [
    purUnitRow({ id: "dev-1", machine_profile_id: "synthetic:demo-multineedle", machine_profile_version: 2, display_name: "Room 1" }),
  ];
}
const READING = (value: number) => ({
  stageKey: null,
  fieldKey: "current",
  value: { kind: "value" as const, value },
  observationSource: "practitioner-entered" as const,
});
const BAD_READING = { ...READING(3), fieldKey: "not_a_real_field" };
type SubmissionInput = Parameters<typeof actions.recordSetupSubmissionAction>[0];
const submit = (over: Partial<SubmissionInput> = {}) =>
  actions.recordSetupSubmissionAction({
    ...ROUTE,
    blockId: "block-1",
    machineId: "dev-1",
    modeKey: "galvanic",
    idempotencyKey: "save-key-0001",
    groups: [{ groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] }],
    ...over,
  });
const submissions = () => DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity");
const SUBMITTED = (extra: Record<string, unknown> = {}) => ({
  submission_id: "sub-1",
  groups: 1,
  readings: 1,
  reused: false,
  ...extra,
});
describe("recordSetupSubmissionAction sends ONE call for the whole save", () => {
  beforeEach(() => synthDevice());
  it("sends every group, with its own channels, in one RPC, DERIVING unit and precision", async () => {
    DB.rpcResult = SUBMITTED({ groups: 2, readings: 2 });
    const out = await submit({
      groups: [
        { groupKey: "g1", newGroupRef: null, channels: [1, 2], readings: [READING(120)] },
        { groupKey: "g2", newGroupRef: null, channels: [3], readings: [READING(80)] },
      ],
    });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(submissions()).toHaveLength(1);
    expect(
      DB.calls.filter((c) => c.fn === "record_treatment_setup_group"),
    ).toHaveLength(0);
    expect(submissions()[0]!.args).toMatchObject({
      p_block_id: "block-1",
      p_studio_machine_id: "dev-1",
      p_mode_key: "galvanic",
      p_idempotency_key: "save-key-0001",
      p_groups: [
        { group_key: "g1", channels: [1, 2], readings: [{ native_unit: expect.stringMatching(/./), decimals: expect.any(Number), value: "120" }] },
        { group_key: "g2", channels: [3] },
      ],
    });
  });
  it("refuses the WHOLE save when any group has an impossible field", async () => {
    const out = await submit({
      groups: [
        { groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] },
        { groupKey: "g2", newGroupRef: null, channels: [2], readings: [BAD_READING] },
      ],
    });
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/not_a_real_field/);
    expect(submissions()).toHaveLength(0);
  });
  it("reports a REUSED submission as reused, not as a fresh save", async () => {
    DB.rpcResult = SUBMITTED({ groups: 2, readings: 5, reused: true });
    const out = await submit();
    expect(out.ok).toBe(true);
    expect(out.reused).toBe(true);
    expect(out.captures).toBe(2);
    expect(out.written).toBe(5);
  });
  it("refuses a save that reports no submission id", async () => {
    DB.rpcResult = { nothing: true };
    const out = await submit();
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/cannot be confirmed/i);
  });
  it("refuses an empty save, and a group with no readings", async () => {
    expect((await submit({ groups: [] })).ok).toBe(false);
    expect((await submit({ groups: [{ groupKey: "g1", newGroupRef: null, channels: [], readings: [] }] })).ok).toBe(false);
  });
  it("requires a signed-in practitioner", async () => {
    SESSION.current = null;
    const out = await submit();
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.code).toBe("unauthenticated");
  });
});
describe("THE VALIDATION IS SHARED, not copied", () => {
  const BLOCK_ACTIONS =
    "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts";
  const VALIDATOR = "lib/machines/validate-submitted-readings.ts";
  it("calls the reading validator ONLY from lib/, never from an action, and DERIVES unit and precision there", () => {
    const hits = (f: string) => (readSource(f).match(/validateReading\(/g) ?? []).length;
    expect(
      hits(VALIDATOR),
      "the shared validator does not call the reading validator at all",
    ).toBeGreaterThan(0);
    for (const f of [SETUP_ACTIONS, BLOCK_ACTIONS]) {
      expect(hits(f), `${f} must not call validateReading itself`).toBe(0);
    }
    expect(readSource(VALIDATOR)).toMatch(/nativeUnit: checked\.field\.unit/);
    expect(readSource(VALIDATOR)).toMatch(/decimals: checked\.field\.decimals/);
  });
  it("is reached by ALL THREE recording paths", () => {
    const setup = readSource(SETUP_ACTIONS);
    for (const fn of ["recordReadingsAction", "recordSetupSubmissionAction"]) {
      const body = setup.slice(setup.indexOf(`export async function ${fn}`)).split(
        "\n}\n",
      )[0]!;
      expect(
        body,
        `${fn} must validate through the shared helper`,
      ).toMatch(/validateSubmittedReadings\(/);
    }
    const block = readSource(BLOCK_ACTIONS);
    const create = block.slice(
      block.indexOf("export async function createTreatmentAreaWithEntryAction"),
      block.indexOf("export type UpdateAreaWithEntryInput"),
    );
    expect(create).toMatch(/validateSubmittedReadings\(/);
  });
});
describe("the connected wrapper forwards the whole SAVE", () => {
  const CONNECTED = readSource("components/machines/machine-first-setup-connected.tsx");
  it("calls the SAVE action, not the per-group one, passing the form's input through WHOLE and returning the reuse flag and counts to the form", () => {
    expect(CONNECTED).not.toMatch(/recordReadingsAction\(/);
    expect(CONNECTED).toMatch(
      /recordSetupSubmissionAction\(\{\s*\.\.\.input,\s*clientId,\s*sessionId,(\s*expectedUpdatedAt: blockVersion \?\? null,)?\s*\}\)/,
    );
    for (const field of ["blockId:", "machineId:", "modeKey:", "groups:"]) {
      expect(
        CONNECTED.includes(`recordSetupSubmissionAction({\n        ${field}`),
        `${field} must not be enumerated at the call site`,
      ).toBe(false);
    }
    for (const field of ["reused", "captures", "written"]) {
      expect(CONNECTED, `${field} must reach the form`).toContain(field);
    }
  });
});
describe("the entry form holds the key across retries", () => {
  const ENTRY = readSource("components/machines/machine-reading-entry.tsx");
  it("takes the key from the state machine, never minting one inline, and sends it as the idempotency key of ONE call, not one per group", () => {
    expect(ENTRY).toMatch(/keyForSave\(save,/);
    const direct = ENTRY.match(/crypto\.randomUUID\(\)/g) ?? [];
    expect(direct.length, "the key must come from keyForSave").toBe(1);
    expect(ENTRY).toMatch(/keyForSave\(save, mintKey \?\? \(\(\) => crypto\.randomUUID\(\)\)\)/);
    expect(ENTRY).toMatch(/idempotencyKey: key/);
    const submitBody = ENTRY.slice(ENTRY.indexOf("async function submit()")).split(
      "\n  }\n",
    )[0]!;
    expect(submitBody).not.toMatch(/for\s*\(/);
    expect((submitBody.match(/await onRecord\(/g) ?? []).length).toBe(1);
  });
});
describe("reading metadata is DERIVED from the profile, never accepted", () => {
  it("refuses a field the profile does not have", async () => {
    synthDevice();
    const out = await actions.recordReadingsAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      groupKey: "g1",
      newGroupRef: null,
      channels: [],
      readings: [BAD_READING],
    });
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/has no field/i);
    expect(out.ok ? "" : out.error).toMatch(/not_a_real_field/);
  });
});
describe("the synthetic demo profile cannot reach production", () => {
  const LOCAL_URL = "http://127.0.0.1:54321";
  const HOSTED_URL = "https://abcdefgh.supabase.co";
  const base = {
    HONE_SYNTHETIC_MACHINE_PROFILE: "1",
    NEXT_PUBLIC_SUPABASE_URL: LOCAL_URL,
  };
  const GATE: Array<[string, Record<string, string>, boolean]> = [
    ["the flag is absent", {}, false],
    ...["0", "true", "yes", "", " 1", "1 "].map((v): [string, Record<string, string>, boolean] => [
      `the flag is ${JSON.stringify(v)}`,
      { ...base, HONE_SYNTHETIC_MACHINE_PROFILE: v },
      false,
    ]),
    ["the exact flag is set against a local stack", base, true],
    ["the flag leaked to VERCEL=1", { ...base, VERCEL: "1" }, false],
    ["the flag leaked to VERCEL_ENV=production", { ...base, VERCEL_ENV: "production" }, false],
    ["the flag leaked to VERCEL_ENV=preview", { ...base, VERCEL_ENV: "preview" }, false],
    ["the flag leaked to VERCEL_ENV=development", { ...base, VERCEL_ENV: "development" }, false],
    ["the flag leaked to AWS_REGION", { ...base, AWS_REGION: "us-east-1" }, false],
    ["the flag leaked to AWS_EXECUTION_ENV", { ...base, AWS_EXECUTION_ENV: "AWS_Lambda_nodejs20.x" }, false],
    ["the flag leaked to KUBERNETES_SERVICE_HOST", { ...base, KUBERNETES_SERVICE_HOST: "10.0.0.1" }, false],
    ["NEXT_PUBLIC_SUPABASE_URL is absent", { HONE_SYNTHETIC_MACHINE_PROFILE: "1" }, false],
    ["NEXT_PUBLIC_SUPABASE_URL is a hosted Supabase project", { ...base, NEXT_PUBLIC_SUPABASE_URL: HOSTED_URL }, false],
    ["NEXT_PUBLIC_SUPABASE_URL is a pooler host", { ...base, NEXT_PUBLIC_SUPABASE_URL: "postgresql://u:p@x.pooler.example.com:5432/postgres" }, false],
    ["NEXT_PUBLIC_SUPABASE_URL is some other remote host", { ...base, NEXT_PUBLIC_SUPABASE_URL: "https://db.example.com" }, false],
    ["the environment is both deployed and hosted", { ...base, VERCEL_ENV: "production", NEXT_PUBLIC_SUPABASE_URL: HOSTED_URL }, false],
    ["NODE_ENV=production against a local stack (NODE_ENV no longer closes the gate)", { ...base, NODE_ENV: "production" }, true],
    ["NODE_ENV=production with no local stack", { HONE_SYNTHETIC_MACHINE_PROFILE: "1", NODE_ENV: "production" }, false],
  ];
  it.each(GATE)("when %s, the gate is open: %s", (_label, env, open) => {
    expect(synthetic.syntheticProfileEnabled(env as unknown as NodeJS.ProcessEnv)).toBe(open);
  });
  it("the runtime catalogue exposes exactly six synthetic identities only gate-open and preserves real profiles", async () => {
    const { MACHINE_CATALOGUE } = await import("@/lib/machines/catalogue");
    const realBefore = structuredClone(MACHINE_CATALOGUE);
    const expectedSyntheticIds = [
      "synthetic:demo-multineedle",
      "synthetic:demo-single-probe",
      "synthetic:native-senior-3g",
      "synthetic:native-junior-3g",
      "synthetic:native-senior-3g-text",
      "synthetic:native-junior-3g-text",
    ].sort();
    const realActiveIds = realBefore.filter((p) => p.availability === "active").map((p) => p.profileId).sort();
    expect(realActiveIds).toEqual(["dectro-apilus:junior-3g", "dectro-apilus:senior-3g", "dectro-apilus:xcell-pur"]);
    const on = synthetic.catalogueForRuntime(base as unknown as NodeJS.ProcessEnv);
    const fixtures = on.filter((p) => p.profileId.startsWith("synthetic:"));
    expect(fixtures.map((p) => p.profileId).sort()).toEqual(expectedSyntheticIds);
    expect(fixtures.every((p) => p.availability === "active")).toBe(true);
    const realOn = on.filter((p) => !p.profileId.startsWith("synthetic:"));
    expect(realOn).toEqual(realBefore);
    realOn.forEach((profile, index) => expect(profile).toBe(MACHINE_CATALOGUE[index]));
    expect(on.filter((p) => p.availability === "active").map((p) => p.profileId).sort())
      .toEqual([...expectedSyntheticIds, ...realActiveIds].sort());
    for (const [label, env] of GATE.filter(([, , open]) => !open)) {
      const off = synthetic.catalogueForRuntime(env as unknown as NodeJS.ProcessEnv);
      expect(off, label).toEqual(realBefore);
      expect(off.some((p) => p.profileId.startsWith("synthetic:")), label).toBe(false);
      expect(off.filter((p) => p.availability === "active").map((p) => p.profileId).sort(), label).toEqual(realActiveIds);
      off.forEach((profile, index) => expect(profile, label).toBe(MACHINE_CATALOGUE[index]));
    }
    expect(MACHINE_CATALOGUE).toEqual(realBefore);
  });
  type Mode = (typeof synthetic.SYNTHETIC_SINGLE_PROBE.modes)[number];
  const fieldsOf = (m: Mode) => new Map(m.fields.map((f) => [f.key, f]));
  const expectDisagree = (a: Mode, b: Mode, onlyA: string[], onlyB: string[]) => {
    const fa = fieldsOf(a);
    const fb = fieldsOf(b);
    expect([...fa.keys()]).toContain("current");
    expect([...fb.keys()]).toContain("current");
    expect(fb.get("current")!.unit).not.toBe(fa.get("current")!.unit);
    expect(fb.get("current")!.decimals).not.toBe(fa.get("current")!.decimals);
    for (const key of onlyA) {
      expect([...fa.keys()]).toContain(key);
      expect([...fb.keys()]).not.toContain(key);
    }
    for (const key of onlyB) {
      expect([...fb.keys()]).toContain(key);
      expect([...fa.keys()]).not.toContain(key);
    }
  };
  it("the second model DISAGREES with the first, which is its whole purpose", () => {
    const single = synthetic.SYNTHETIC_SINGLE_PROBE;
    const multi = synthetic.SYNTHETIC_DEMO_PROFILE;
    expectDisagree(multi.modes[0]!, single.modes[0]!, [], ["pulse_width"]);
    expect(multi.channels?.count).toBeGreaterThan(0);
    expect(single.channels).toBeUndefined();
    expect(single.modes[0]!.key).not.toBe(multi.modes[0]!.key);
  });
  it("the second model's TWO MODES disagree, so a mode switch is falsifiable", () => {
    const single = synthetic.SYNTHETIC_SINGLE_PROBE;
    expect(single.modes.length, "the mode picker needs a choice to render").toBeGreaterThan(1);
    const byKey = new Map(single.modes.map((m) => [m.key, m]));
    const blend = byKey.get("blend")!;
    const therm = byKey.get("thermolysis")!;
    expect(blend, "blend must stay - existing tests read modes[0]").toBeDefined();
    expect(therm).toBeDefined();
    expect(single.modes[0]!.key, "blend stays first").toBe("blend");
    expectDisagree(blend, therm, ["pulse_width"], ["intensity"]);
    for (const m of single.modes) {
      expect(m.requiresInstalledOption, `${m.key} must need no option`).toBeUndefined();
      expect(m.availability, `${m.key} must be active to be offered`).toBe("active");
    }
  });
  it("both models name themselves synthetic, so neither can be mistaken for a real unit or a borrowed family", () => {
    for (const p of [synthetic.SYNTHETIC_DEMO_PROFILE, synthetic.SYNTHETIC_SINGLE_PROBE]) {
      expect(p.manufacturer).toBe("Synthetic");
      expect(p.family).toBe("Synthetic/Demo");
      expect(p.model).toMatch(/demo/i);
    }
    expect(synthetic.SYNTHETIC_DEMO_PROFILE.evidence[0]!.establishes).toMatch(
      /NOTHING about any real machine/i,
    );
  });
});
describe("a remembered machine that is not usable is explained, not flattened", () => {
  const remember = () => {
    signIn("studio-1", "pract-1");
    DB.rowsFor.practitioners = [{ default_machine_id: "room-9", default_machine_mode: null }];
  };
  it.each([
    ["an unreadable inventory: the selection could not be CONFIRMED, not that it is gone", (): void => { DB.errorFor.studio_machines = { message: "connection reset" }; }, [/could not be (read|confirmed)/i], /no longer registered/i],
    ["CONTROL: a readable inventory without the unit says so", (): void => { DB.rowsFor.studio_machines = []; }, [/no longer registered/i], null],
    ["a RETIRED machine is named, as taken out of service, not as missing", (): void => { DB.rowsFor.studio_machines = [{ id: "room-9", display_name: "Room 9", retired_at: "2026-10-01T00:00:00Z" }]; }, [/out of service/i, /Room 9/], /no longer registered/i],
  ])("%s", async (_label, arrange, reasons, notReason) => {
    remember();
    arrange();
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.rememberedUnavailable?.deviceId).toBe("room-9");
    for (const reason of reasons) expect(ctx.rememberedUnavailable?.reason).toMatch(reason);
    if (notReason) expect(ctx.rememberedUnavailable?.reason).not.toMatch(notReason);
    expect(ctx.remembered, "nothing may be selected on unverified ground").toBeNull();
  });
  it("a readable inventory containing the unit selects it normally", async () => {
    remember();
    DB.rowsFor.studio_machines = [
      purUnitRow({ id: "room-9", studio_id: "studio-1", machine_profile_id: "synthetic:demo", display_name: "Room 9" }),
    ];
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(
      ctx.remembered !== null || ctx.rememberedUnavailable !== null,
      "a stored selection must always be either usable or explained",
    ).toBe(true);
  });
});
describe("loadMachineSetupContext reads the block's recorded captures", () => {
  const BLOCK = { ...ROUTE, blockId: "block-1" };
  const READING_ROW = { ...SETUP_ROW, id: "rd-0001", recorded_by_practitioner_id: "pract-owner-a" };
  beforeEach(() => signIn("studio-fett", "pract-owner-a", "owner"));
  it.each([
    ["one capture", [READING_ROW]],
    ["nothing", []],
  ])("returns what the charted block holds (%s), and a successful read is never reported unavailable", async (_label, rows) => {
    DB.rowsFor = { treatment_setup_readings: rows };
    const ctx = await actions.loadMachineSetupContext(BLOCK);
    expect(ctx.recordedSetup.map((c) => [c.fieldKey, c.captureId])).toEqual(rows.map(() => ["current", "cap-1"]));
    expect(ctx.recordedSetupUnavailable).toBe(false);
  });
  it("returns NONE without a block, which in create mode is simply true and not unavailable", async () => {
    DB.rowsFor = { treatment_setup_readings: [READING_ROW] };
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.recordedSetup).toEqual([]);
    expect(ctx.recordedSetupUnavailable).toBe(false);
  });
  it("reports unavailable and degrades to EMPTY when the read fails, rather than losing the chart", async () => {
    DB.errorFor.treatment_setup_readings = { message: "connection reset" };
    const ctx = await actions.loadMachineSetupContext(BLOCK);
    expect(ctx.recordedSetupUnavailable).toBe(true);
    expect(ctx.recordedSetup).toEqual([]);
    expect(ctx.scope).not.toBeNull();
  });
  it("asks for the recorded unit's NAME too, in ONE lookup", async () => {
    DB.rowsFor = {
      treatment_setup_readings: [READING_ROW],
      studio_machines: [
        { ...purUnitRow(), id: "dev-1", machine_profile_id: "synthetic:demo-multineedle", machine_profile_version: 2, display_name: "Room 9 unit", retired_at: "2026-10-01T00:00:00Z" },
      ],
    };
    const ctx = await actions.loadMachineSetupContext(BLOCK);
    expect(ctx.unitNames["dev-1"]).toBe("Room 9 unit");
  });
});
describe("the prior-unit suggestion fails CLOSED when the remembered-machine read fails", () => {
  const demo = synthetic.SYNTHETIC_DEMO_PROFILE;
  it("offers the previous unit when the read answers 'nothing remembered' (CONTROL), and NOTHING once that read fails", async () => {
    stubSynthetic();
    signIn("studio-1", "pract-1");
    DB.rowsFor.studio_machines = [
      { ...purUnitRow(), id: "room-9", studio_id: "studio-1", machine_profile_id: demo.profileId, machine_profile_version: demo.version, display_name: "Room 9" },
    ];
    DB.rpcResult = [
      {
        ...SETUP_ROW,
        session_block_id: "block-0",
        machine_profile_id: demo.profileId,
        machine_profile_version: demo.version,
        value_numeric: 100,
        capture_id: "cap-0",
        studio_machine_id: "room-9",
        recorded_at: "2026-10-01T10:00:00Z",
      },
    ];
    DB.rowsFor.practitioners = [{ default_machine_id: null, default_machine_mode: null }];
    expect((await actions.loadMachineSetupContext(ROUTE)).suggestedMachine?.deviceId).toBe("room-9");
    DB.errorFor.practitioners = { message: "connection reset" };
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.suggestedMachine).toBeNull();
    expect(ctx.remembered).toBeNull();
  });
});
describe("readingsForBlockAction reports a DEFINITIVE refusal apart from a transient failure", () => {
  const input = { ...ROUTE, blockId: "block-1" };
  const readCalls = () => DB.calls.filter((c) => c.fn === "setup_readings_for_block").length;
  it("RETRY: a code-less error then success returns the readings (no failure for the caller), after exactly two reads", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.readSequence = [{ message: "FetchError: socket hang up" }, null];
    const out = await actions.readingsForBlockAction(input);
    expect(out.ok).toBe(true);
    expect(readCalls()).toBe(2);
  });
  it.each([
    ["not signed in is an ACCESS refusal", async (): Promise<void> => { SESSION.current = null; }, { ok: false, refused: "access" }, 0],
    ["a refused route (the session is not this client's, or a lineage lookup error) is UNAVAILABLE, not an accusation of access", async (): Promise<void> => { LINEAGE.throws = new (await import("@/lib/sessions/session-lineage")).SessionLineageError("Treatment session not found."); }, { ok: false, refused: "unavailable" }, 0],
    ["the database's not-found for the block (deleted in another tab) is UNAVAILABLE", async (): Promise<void> => { DB.readSequence = [{ message: "Unknown treatment block for this session.", code: "P0002" }, null]; }, { ok: false, refused: "unavailable" }, 1],
    ["an insufficient-privilege error is an ACCESS refusal, never retried", async (): Promise<void> => { DB.readSequence = [{ message: "denied", code: "42501" }, null]; }, { ok: false, refused: "access" }, 1],
    ["NEGATIVE CONTROL: a CODED transient failure is NOT a refusal and is never retried", async (): Promise<void> => { DB.readSequence = [{ message: "connection reset", code: "08006" }, null]; }, { ok: false }, 1],
    ["RETRY: two code-less failures are a failure (not a refusal)", async (): Promise<void> => { DB.readSequence = [{ message: "Unexpected token < in JSON" }, { message: "Unexpected token < in JSON" }]; }, { ok: false }, 2],
  ])("%s", async (_label, arrange, expected, reads) => {
    signIn("studio-fett", "pract-owner-a", "owner");
    await arrange();
    expect(await actions.readingsForBlockAction(input)).toEqual(expected);
    expect(readCalls()).toBe(reads);
  });
});
describe("the staleness refusal, narrowed to the revise path", () => {
  const movedSnapshot = () => {
    synthDevice();
    DB.rowsFor.treatment_setup_readings = [
      { ...SETUP_ROW, group_key: "g1" },
      { ...SETUP_ROW, group_key: "g2" },
    ];
  };
  const REVISE_AND_ADD = {
    expectedGroupKeys: ["g1"],
    groups: [
      { groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] },
      { groupKey: null, newGroupRef: "g2", channels: [2], readings: [READING(130)] },
    ],
  };
  it("a NEW group from a stale draft is ACCEPTED, and reaches the database", async () => {
    movedSnapshot();
    DB.rpcResult = SUBMITTED({ submission_id: "sub-new" });
    const out = await submit({
      expectedGroupKeys: ["g1"],
      groups: [{ groupKey: null, newGroupRef: "g2", channels: [1], readings: [READING(120)] }],
    });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(submissions(), "the save was refused, or never reached the command").toHaveLength(1);
    const groups = submissions()[0]!.args.p_groups as Array<Record<string, unknown>>;
    expect(groups[0]!.new_group_ref).toBe("g2");
    expect(
      "group_key" in groups[0]!,
      "a new group must not carry a group_key at all - a JSON null still counts as present",
    ).toBe(false);
  });
  it("a COMMITTED retry (revise + add, answer lost) reaches the command and is reused", async () => {
    movedSnapshot();
    DB.rowsFor.treatment_setup_submissions = [{ id: "sub-committed" }];
    DB.rpcResult = SUBMITTED({ submission_id: "sub-committed", groups: 2, readings: 2, reused: true });
    const out = await submit(REVISE_AND_ADD);
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    if (!out.ok) return;
    expect(out.reused).toBe(true);
    expect(
      submissions(),
      "the retry never reached the command that recognises the key",
    ).toHaveLength(1);
  });
  it.each([
    ["a REVISE from a moved snapshot is still REFUSED, and writes nothing", (): void => { DB.rpcResult = SUBMITTED({ submission_id: "sub-should-not-happen" }); }, { expectedGroupKeys: ["g1"] }],
    ["CONTROL: the same moved set with NO committed submission is still refused", (): void => { DB.rowsFor.treatment_setup_submissions = []; }, REVISE_AND_ADD],
    ["a FAILED key lookup keeps the staleness check (not 'no submission', not 'committed')", (): void => { DB.errorFor.treatment_setup_submissions = { message: "boom" }; }, REVISE_AND_ADD],
  ])("%s", async (_label, arrangeKey, input) => {
    movedSnapshot();
    arrangeKey();
    const out = await submit(input);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error).toBe(SETUP_GROUPS_MOVED);
    expect(submissions(), "the command ran anyway").toHaveLength(0);
  });
  it("CONTROL: an UNCHANGED snapshot lets a revise through", async () => {
    synthDevice();
    DB.rowsFor.treatment_setup_readings = [{ ...SETUP_ROW, group_key: "g1" }];
    DB.rpcResult = SUBMITTED({ submission_id: "sub-revise" });
    const out = await submit({ expectedGroupKeys: ["g1"] });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(submissions()).toHaveLength(1);
  });
});
describe("recordSetupSubmissionAction hands back the new block version", () => {
  beforeEach(() => synthDevice());
  const STALE_VERSION = { code: "P0001", message: "stale_block_version: this settings block was changed elsewhere" };
  it("sends the held version, returns the version the command returned and revalidates the session page", async () => {
    revalidatePathMock.mockClear();
    DB.rpcResult = SUBMITTED({ block_updated_at: "v2" });
    const out = await submit({ expectedUpdatedAt: "v1" });
    expect(out.ok).toBe(true);
    expect((out as { updatedAt?: string }).updatedAt).toBe("v2");
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_expected_updated_at: "v1" });
    expect(revalidatePathMock).toHaveBeenCalledTimes(1);
    expect(revalidatePathMock).toHaveBeenCalledWith("/clients/client-ana/sessions/session-1");
  });
  it.each([
    ["without a held version", {}, SUBMITTED()],
    ["NEGATIVE CONTROL: a replay (reused=true carries no block_updated_at), so the next block save still conflicts", { expectedUpdatedAt: "v1" }, SUBMITTED({ reused: true })],
  ])("%s: no token is handed back", async (_label, over, result) => {
    DB.rpcResult = result;
    const out = await submit(over);
    expect(out.ok).toBe(true);
    expect("updatedAt" in out).toBe(false);
  });
  it("NEGATIVE CONTROL: a stale_block_version refusal rolls the save back, reads as changed-elsewhere and revalidates nothing", async () => {
    revalidatePathMock.mockClear();
    DB.rpcError = STALE_VERSION;
    const out = await submit({ expectedUpdatedAt: "v1" });
    expect(out.ok).toBe(false);
    expect((out as { code?: string }).code).toBe("rejected");
    expect((out as { error?: string }).error).toMatch(/changed elsewhere/);
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
});
const UNIT_ID = "11111111-1111-4111-8111-111111111111";
const UNIT_MODE = "galvanic";
const unitRow = (over: Record<string, unknown> = {}) => purUnitRow({
  id: UNIT_ID,
  studio_id: "studio-1",
  machine_profile_id: synthetic.SYNTHETIC_DEMO_PROFILE.profileId,
  machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version,
  display_name: "Room 9",
  ...over,
});
function arrangeUnit(over: Record<string, unknown> = {}) {
  stubSynthetic();
  DB.rowsFor.studio_machines = [unitRow(over)];
}
const RECEIPT = (updatedAt: string) => ({
  updated_at: updatedAt,
  reused: false,
  machine_profile_id: "fixture:p",
  studio_machine_id: UNIT_ID,
  machine_mode_key: "flash",
});
const IDENTITY_ARGS = {
  clientId: "client-ana",
  sessionId: "session-1",
  blockId: "block-1",
  deviceId: UNIT_ID as string | null,
  modeKey: UNIT_MODE,
  profileId: null as string | null,
  idempotencyKey: "pick-key-0001",
};
const identify = (over: Partial<Parameters<typeof actions.recordBlockMachineIdentityAction>[0]> = {}) =>
  actions.recordBlockMachineIdentityAction({ ...IDENTITY_ARGS, ...over });
const identityWrites = () => DB.calls.filter((c) => c.fn === "record_block_machine_identity");
describe("recordBlockMachineIdentityAction: refusals from the command, and the block version it hands back", () => {
  const STALE_VERSION = { code: "P0001", message: "stale_block_version: this settings block was changed elsewhere" };
  beforeEach(() => {
    arrangeUnit();
    signIn("studio-1", "prac-1", "practitioner");
  });
  it("without 0301, a missing command (PGRST202) is a visible, definitive 'can't save the machine choice yet'", async () => {
    DB.rpcError = { code: "PGRST202", message: "Could not find the function" };
    expect(await identify()).toMatchObject({ ok: false, code: "rejected", error: expect.stringMatching(/can't save the machine choice yet/i) });
  });
  it("NEGATIVE CONTROL: another refusal keeps its own message, not the 0301 one, stays 'rejected' and returns no token", async () => {
    DB.rpcError = { code: "23514", message: "check violation" };
    const out = await identify({ expectedUpdatedAt: "v1" });
    expect(out).toMatchObject({ ok: false, code: "rejected" });
    if (!out.ok) expect(out.error).not.toMatch(/yet/i);
    expect("updatedAt" in out).toBe(false);
  });
  it("MultiPlex on a legacy-valued area: the command's refusal is returned as rejected, with no identity reported as stored", async () => {
    arrangeUnit({ machine_profile_id: PUR_PROFILE, machine_profile_version: 1 });
    DB.rpcError = { code: "P0001", message: "This area already holds xCell Pur readings; add a new area for another machine." };
    const out = await identify({ blockId: "block-legacy", modeKey: "multiplex" });
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.code).toBe("rejected");
    expect((out as { identity?: unknown }).identity).toBeUndefined();
    expect(identityWrites()).toHaveLength(1);
  });
  it("NEGATIVE CONTROL: the same MultiPlex request on an area with no legacy values is stored", async () => {
    arrangeUnit({ machine_profile_id: PUR_PROFILE, machine_profile_version: 1 });
    DB.rpcResult = { ...RECEIPT("v3"), machine_profile_id: PUR_PROFILE, machine_mode_key: "multiplex" };
    expect((await identify({ blockId: "block-legacy", modeKey: "multiplex" })).ok).toBe(true);
  });
  it("passes the held version to the command, returns the version the command returned and revalidates the session page", async () => {
    revalidatePathMock.mockClear();
    DB.rpcResult = RECEIPT("v2");
    expect(await identify({ expectedUpdatedAt: "v1" })).toMatchObject({ ok: true, updatedAt: "v2", reused: false });
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_expected_updated_at: "v1", p_idempotency_key: "pick-key-0001" });
    expect(revalidatePathMock).toHaveBeenCalledTimes(1);
    expect(revalidatePathMock).toHaveBeenCalledWith("/clients/client-ana/sessions/session-1");
  });
  it("without a held version it sends null; a reply that is not the receipt object is UNKNOWN, never 'saved'", async () => {
    DB.rpcResult = RECEIPT("v2");
    expect((await identify()).ok).toBe(true);
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_expected_updated_at: null });
    DB.rpcResult = null;
    expect(await identify()).toMatchObject({ ok: false, code: "unknown" });
  });
  it("NEGATIVE CONTROL: a stale_block_version refusal is the changed-elsewhere conflict, with no token; it and any other refusal revalidate nothing", async () => {
    revalidatePathMock.mockClear();
    DB.rpcError = STALE_VERSION;
    const out = await identify({ expectedUpdatedAt: "v1" });
    expect(out.ok).toBe(false);
    expect((out as { error?: string }).error).toMatch(/changed elsewhere/);
    expect("updatedAt" in out).toBe(false);
    DB.rpcError = { code: "23514", message: "check violation" };
    expect((await identify({ expectedUpdatedAt: "v1" })).ok).toBe(false);
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
  it("a replay returns the STORED version and identity with reused: true", async () => {
    DB.rpcResult = { ...RECEIPT("v2"), reused: true };
    expect(await identify({ expectedUpdatedAt: "v1" })).toEqual({
      ok: true,
      reused: true,
      updatedAt: "v2",
      identity: { profileId: "fixture:p", deviceId: UNIT_ID, modeKey: "flash" },
    });
  });
});
describe("recordBlockMachineIdentityAction checks the choice against the unit's contract first", () => {
  beforeEach(() => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcResult = RECEIPT("v2");
  });
  it.each([
    ["no profile id", null],
    ["the unit's own profile id (NEGATIVE CONTROL for the mismatch case)", synthetic.SYNTHETIC_DEMO_PROFILE.profileId],
  ])("CONTROL: a supported mode on a registered unit, with %s, is saved and the command is called once with it", async (_label, profileId) => {
    arrangeUnit();
    const out = await identify({ profileId });
    expect(out.ok).toBe(true);
    expect(identityWrites()).toHaveLength(1);
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_mode_key: UNIT_MODE });
  });
  it.each([
    ["a mode the unit's model does not offer (with clear copy)", {}, { modeKey: "blend" }, "rejected", [/does not offer that mode/i, /nothing was saved/i]],
    ["an invented mode key", {}, { modeKey: "not-a-mode" }, null, []],
    ["a unit registered against a superseded profile version", { machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version - 1 }, {}, null, []],
    ["a profile id that is not the unit's own", {}, { profileId: "some-other-profile" }, "rejected", []],
    ["the legacy model (no unit) with a mode, since it carries none", {}, { deviceId: null, modeKey: "thermo", profileId: "dectro-apilus:xcell" }, null, []],
    ["an unreadable inventory (UNKNOWN: the retry key is kept, never 'saved')", { unreadable: true }, {}, "unknown", []],
  ])("%s is refused before the command, nothing written", async (_label, unitOver, argsOver, code, words) => {
    const { unreadable, ...over } = unitOver as Record<string, unknown>;
    arrangeUnit(over);
    if (unreadable) DB.errorFor.studio_machines = { message: "boom" };
    const out = await identify(argsOver);
    expect(out.ok).toBe(false);
    if (code) expect(out).toMatchObject({ code });
    for (const w of words) expect((out as { error?: string }).error).toMatch(w);
    expect(identityWrites()).toHaveLength(0);
  });
  it.each([
    ["a unit that is not this studio's", { studio_id: "studio-other" }, null],
    ["a retired unit", { retired_at: "2026-10-01T00:00:00Z" }, /out of service/i],
  ])("%s: the command is asked and refuses the NEW write; the clear words come back", async (_label, over, words) => {
    arrangeUnit(over);
    DB.rpcResult = null;
    DB.rpcError = { code: "23514", message: "That machine is not available in this studio." };
    const out = await identify();
    expect(out).toMatchObject({ ok: false, code: "rejected" });
    if (!out.ok && words) expect(out.error).toMatch(words);
    expect(identityWrites()).toHaveLength(1);
  });
  describe("a same-key retry of a committed write recovers whatever has changed since", () => {
    const STORED_ROW = [{ id: "block-1", machine_profile_id: null, studio_machine_id: UNIT_ID, machine_mode_key: UNIT_MODE }];
    const REPLAY = { ...RECEIPT("v2"), reused: true, machine_mode_key: UNIT_MODE };
    it("the full story: the write commits and its reply is lost (UNKNOWN), the unit is then retired, the same key recovers the stored result", async () => {
      arrangeUnit();
      DB.rpcError = { message: "fetch failed" };
      expect(await identify()).toMatchObject({ ok: false, code: "unknown" });
      DB.calls = [];
      DB.rpcError = null;
      DB.rpcResult = REPLAY;
      arrangeUnit({ retired_at: "2026-11-07T00:00:00Z" });
      expect(await identify()).toMatchObject({ ok: true, reused: true, updatedAt: "v2" });
      expect(identityWrites()).toHaveLength(1);
      expect(DB.calls.at(-1)?.args).toMatchObject({ p_idempotency_key: "pick-key-0001" });
    });
    it.each([
      ["the inventory read fails at retry time", (): void => { arrangeUnit(); DB.errorFor.studio_machines = { message: "boom" }; }],
      ["the mode is no longer offered", (): void => { arrangeUnit({ machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version - 1 }); }],
    ])("%s but the block already stores this choice: the key still recovers the replay", async (_label, arrange) => {
      arrange();
      DB.rowsFor.session_blocks = STORED_ROW;
      DB.rpcResult = REPLAY;
      expect(await identify()).toMatchObject({ ok: true, reused: true });
    });
    it("NEGATIVE CONTROL: the same impossible choice with NOTHING stored is still refused before the command", async () => {
      arrangeUnit({ machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version - 1 });
      DB.rowsFor.session_blocks = [{ id: "block-1", machine_profile_id: null, studio_machine_id: null, machine_mode_key: null }];
      expect((await identify()).ok).toBe(false);
      expect(identityWrites()).toHaveLength(0);
    });
  });
});
describe("callers of the area identity write", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === "node_modules" || e.name === ".next" ? [] : e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.(ts|tsx)$/.test(e.name) ? [`${dir}/${e.name}`] : [],
    );
  const files = ["app", "components", "lib"].flatMap(walk);
  const callers = (needle: RegExp) => files.filter((f) => needle.test(readFileSync(f, "utf8"))).sort();
  it("recordBlockMachineIdentityAction is referenced by the action module and the panel's wrapper only", () => {
    expect(callers(/recordBlockMachineIdentityAction/)).toEqual([
      "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
      "components/machines/machine-first-setup-connected.tsx",
    ]);
  });
  it("the query function and the RPC are referenced by the action module and the query module only", () => {
    expect(callers(/\brecordBlockMachineIdentity\b|record_block_machine_identity/)).toEqual([
      "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
      "lib/machines/machine-queries.ts",
    ]);
  });
});
describe("loadMachineSetupContext and the platform rollout", () => {
  const NEW_SETUP = { clientId: "client-ana", sessionId: "session-1" };
  const EXISTING = { clientId: "client-ana", sessionId: "session-1", blockId: "block-1" };
  const existingPurBlock = () => {
    DB.rowsFor.session_blocks = [{ studio_machine_id: "unit-pur" }];
    DB.rowsFor.studio_machines = [{ id: "unit-pur" }];
  };
  const arrangePur = (history = true) => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = history;
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    DB.rowsFor.studio_machines = [purUnitRow()];
  };
  const deviceIds = (ctx: Awaited<ReturnType<typeof actions.loadMachineSetupContext>>) => ctx.devices.map((d) => d.deviceId);
  it("a FAILED rollout read for a studio with legacy history gives no route (read once), withholds the legacy offer and returns the retryable message; OFF hides the route without it", async () => {
    signIn("studio-one", "pract-a");
    HISTORY.value = true;
    for (const v of ["error", "off"] as const) {
      ROLLOUT.value = v; ROLLOUT.reads = 0;
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ROLLOUT.reads, v).toBe(1);
      expect(ctx.multiplexRoute, v).toBeNull();
      if (v === "error") {
        expect(ctx.legacyMachine).toBeNull();
        expect(ctx.inventoryReason).toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
        expect(ctx.rolloutNotice).toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
      } else {
        expect(ctx.inventoryReason).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
      }
    }
  });
  it("OFF or an ERROR keeps an EXISTING xCell Pur block's route: the rollout is not even read and the offer stays", async () => {
    for (const v of ["off", "error"] as const) {
      signIn("studio-one", "pract-a");
      HISTORY.value = true; ROLLOUT.value = v; ROLLOUT.reads = 0; existingPurBlock();
      const ctx = await actions.loadMachineSetupContext(EXISTING);
      expect(ROLLOUT.reads, v).toBe(0);
      expect(ctx.legacyMachine, v).not.toBeNull();
      expect(ctx.inventoryReason, v).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
    }
  });
  it("a registered unit is the route's unit and a choice only with the rollout On; Off or a FAILED read gives the placeholder route and withholds the unit altogether", async () => {
    arrangePur();
    ROLLOUT.value = "on";
    const on = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(on.multiplexRoute).toEqual({ deviceId: PUR_UNIT, modeKey: "multiplex", unspecified: false });
    expect(deviceIds(on)).toContain(PUR_UNIT);
    for (const v of ["off", "error"] as const) {
      ROLLOUT.value = v;
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ctx.multiplexRoute, v).toEqual({ deviceId: "unspecified:xcell-pur", modeKey: "multiplex", unspecified: true });
      expect(deviceIds(ctx), v).not.toContain(PUR_UNIT);
      if (v === "off") expect(ctx.rolloutNotice).toBeNull();
      if (v === "error") expect([ctx.legacyMachine, ctx.inventoryReason]).toEqual([null, ROLLOUT_UNAVAILABLE_MESSAGE]);
    }
  });
  describe("every selection pointing at the xCell unit is withheld at the loader when the rollout read fails", () => {
    const reading = {
      ...SETUP_ROW, machine_profile_id: PUR_PROFILE, machine_profile_version: 1, mode_key: "multiplex", field_key: "slow_duration",
      value_numeric: 2, native_unit: "s", studio_machine_id: PUR_UNIT, recorded_at: "2026-10-01T10:00:00Z",
    };
    const both = async (input: typeof NEW_SETUP | typeof EXISTING) => {
      ROLLOUT.value = "on";
      const on = await actions.loadMachineSetupContext(input);
      ROLLOUT.value = "error";
      const failed = await actions.loadMachineSetupContext(input);
      ROLLOUT.value = "off";
      const off = await actions.loadMachineSetupContext(input);
      return { on, failed, off };
    };
    it("remembered and the client's last machine (a new block)", async () => {
      arrangePur();
      DB.rowsFor.practitioners = [{ default_machine_id: PUR_UNIT, default_machine_mode: "multiplex" }];
      CLIENT_LAST.value = { profileId: PUR_PROFILE, deviceId: PUR_UNIT, modeKey: "multiplex" };
      const { on, failed, off } = await both(NEW_SETUP);
      expect(on.remembered?.deviceId).toBe(PUR_UNIT);
      expect(on.clientLastMachine?.deviceId).toBe(PUR_UNIT);
      expect(failed.remembered).toBeNull();
      expect(failed.clientLastMachine).toBeNull();
      expect(off.remembered).toBeNull();
      expect(off.clientLastMachine).toBeNull();
      expect(deviceIds(off)).not.toContain(PUR_UNIT);
    });
    it("the suggested machine (nothing remembered; the client's last recorded setup used the unit)", async () => {
      arrangePur();
      DB.rowsFor.practitioners = [{ default_machine_id: null, default_machine_mode: null }];
      DB.rpcResult = [reading];
      const { on, failed, off } = await both(NEW_SETUP);
      expect(on.suggestedMachine?.deviceId).toBe(PUR_UNIT);
      expect(failed.suggestedMachine).toBeNull();
      expect(off.suggestedMachine).toBeNull();
    });
    it("the restored selection (an existing block whose recorded readings used the unit)", async () => {
      arrangePur();
      DB.rowsFor.practitioners = [{ default_machine_id: null, default_machine_mode: null }];
      DB.rowsFor.session_blocks = [{ studio_machine_id: null }];
      DB.rowsFor.treatment_setup_readings = [reading];
      const { on, failed, off } = await both(EXISTING);
      expect(on.restoredSelection?.deviceId).toBe(PUR_UNIT);
      expect(failed.restoredSelection).toBeNull();
      expect(off.restoredSelection?.deviceId).toBe(PUR_UNIT);
    });
  });
  describe("a studio that registered an xCell unit but has NO legacy xCell history", () => {
    const arrange = () => {
      arrangePur(false);
      DB.rowsFor.practitioners = [{ default_machine_id: PUR_UNIT, default_machine_mode: "multiplex" }];
    };
    it("reads the rollout; with it OFF or a failed read a NEW setup cannot start on the unit (listed no more, not preselected)", async () => {
      arrange();
      ROLLOUT.value = "on";
      const on = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ROLLOUT.reads).toBe(1);
      expect(deviceIds(on)).toContain(PUR_UNIT);
      expect(on.remembered?.deviceId).toBe(PUR_UNIT);
      expect(on.multiplexRoute, "a studio without the xCell choice gets MultiPlex on the placeholder, never on its registered unit").toMatchObject({ unspecified: true });
      for (const v of ["off", "error"] as const) {
        ROLLOUT.value = v;
        const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
        expect(deviceIds(ctx), v).not.toContain(PUR_UNIT);
        expect(ctx.remembered, v).toBeNull();
      }
      expect((await actions.loadMachineSetupContext(NEW_SETUP)).rolloutNotice, "a failed read carries the retryable message").toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
    });
    it("an EXISTING block already on the unit keeps it with the rollout OFF (no rollout read is needed)", async () => {
      arrange();
      existingPurBlock();
      ROLLOUT.value = "off";
      const ctx = await actions.loadMachineSetupContext(EXISTING);
      expect(deviceIds(ctx)).toContain("unit-pur");
      expect(ROLLOUT.reads).toBe(0);
    });
    it("a RETIRED unit and no history means no rollout read at all", async () => {
      arrange();
      DB.rowsFor.studio_machines = [purUnitRow({ retired_at: "2026-10-01T00:00:00Z" })];
      ROLLOUT.value = "error";
      await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ROLLOUT.reads).toBe(0);
    });
  });
  it("a studio with NO legacy history makes no rollout read and keeps its own reason, whatever the rollout says (outage blast radius)", async () => {
    signIn("studio-one", "pract-a");
    for (const v of ["error", "off", "on"] as const) {
      HISTORY.value = false; ROLLOUT.value = v; ROLLOUT.reads = 0;
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ROLLOUT.reads, v).toBe(0);
      expect(ctx.legacyMachine, v).toBeNull();
      expect(ctx.multiplexRoute, v).toBeNull();
      expect(ctx.inventoryReason, v).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
    }
  });
});
describe("the rollout is re-read at write time by every path that assigns an xCell identity", async () => {
  const { XCELL_ROLLOUT_OFF_MESSAGE, ROLLOUT_UNAVAILABLE_MESSAGE_SAVE, XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN, ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN, XCELL_RECEIPT_UNKNOWN_MESSAGE } = await import("@/lib/machines/xcell-rollout-guard");
  const PUR = { machine_profile_id: PUR_PROFILE, machine_profile_version: 1 };
  const ROUTE_ARGS = { clientId: "client-ana", sessionId: "session-1", blockId: "block-1" };
  const GROUP = { groupKey: null, newGroupRef: "n1", channels: [1], readings: [READING(1)] };
  type Path = { name: string; rpc: string; run: (unitId: string, mode: string) => Promise<{ ok: boolean; error?: string }> };
  const PATHS: Path[] = [
    {
      name: "the identity command",
      rpc: "record_block_machine_identity",
      run: (u, m) => actions.recordBlockMachineIdentityAction({ ...ROUTE_ARGS, deviceId: u, modeKey: m, profileId: null, idempotencyKey: "pick-key-0001" }) as never,
    },
    {
      name: "the single group save",
      rpc: "record_treatment_setup_group",
      run: (u, m) => actions.recordReadingsAction({ ...ROUTE_ARGS, machineId: u, modeKey: m, ...GROUP }) as never,
    },
    {
      name: "the whole-setup submission (also add-pass)",
      rpc: "record_setup_submission_with_identity",
      run: (u, m) => actions.recordSetupSubmissionAction({ ...ROUTE_ARGS, machineId: u, modeKey: m, idempotencyKey: "save-key-0001", groups: [GROUP] }) as never,
    },
  ];
  const arrange = (profile: Record<string, unknown>) => {
    stubSynthetic();
    signIn("studio-1", "prac-1", "practitioner");
    DB.rowsFor.studio_machines = [unitRow(profile)];
    DB.rpcResult = RECEIPT("v2");
  };
  for (const p of PATHS) {
    describe(p.name, () => {
      it("Off is refused with the plain message, a failed read with the retryable one, and no command is sent", async () => {
        const identity = p.rpc === "record_block_machine_identity";
        arrange(PUR); ROLLOUT.value = "off";
        const off = await p.run(UNIT_ID, "multiplex");
        expect(off.ok).toBe(false);
        expect(off.error).toBe(identity ? XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN : XCELL_ROLLOUT_OFF_MESSAGE);
        ROLLOUT.value = "error";
        const failed = await p.run(UNIT_ID, "multiplex");
        expect(failed.ok).toBe(false);
        expect(failed.error).toBe(identity ? ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN : ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
        expect(failed.error).toContain(identity ? "reload the chart" : "Nothing was saved.");
        expect(DB.calls.filter((c) => c.fn === p.rpc)).toHaveLength(0);
      });
      it("On: reads the rollout once and is not refused by it", async () => {
        arrange(PUR); ROLLOUT.value = "on";
        const out = await p.run(UNIT_ID, "multiplex");
        expect(ROLLOUT.reads).toBe(1);
        expect(out.error).not.toBe(XCELL_ROLLOUT_OFF_MESSAGE);
        expect(out.error).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
        if (p.rpc === "record_block_machine_identity") {
          expect(out.ok, "the identity command is a real write, not only 'not refused'").toBe(true);
          expect(identityWrites()).toHaveLength(1);
        }
      });
      it("an EXISTING block already on this unit is unaffected, and neither it nor a unit that is NOT the xCell reads the rollout, Off or failing", async () => {
        for (const v of ["off", "error"] as const) {
          arrange(PUR); ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
          DB.rowsFor.session_blocks = [{ studio_machine_id: UNIT_ID, machine_profile_id: PUR_PROFILE, machine_mode_key: "multiplex" }];
          const out = await p.run(UNIT_ID, "multiplex");
          expect(ROLLOUT.reads, v).toBe(0);
          expect(out.error, v).not.toBe(XCELL_ROLLOUT_OFF_MESSAGE);
          expect(out.error, v).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
          arrange({}); delete DB.rowsFor.session_blocks;
          await p.run(UNIT_ID, UNIT_MODE);
          expect(ROLLOUT.reads, `${v}, not the xCell`).toBe(0);
        }
      });
    });
  }
  describe("a non-canonical retry key (tab, newline, Unicode space; leading or trailing) is refused up front", () => {
    const WHITESPACE = ["\t", "\n", "\r", "\u00a0", "\u2003", "\u3000", "\u200b", " "];
    const variantsOf = (key: string) => WHITESPACE.flatMap((w) => [w + key, key + w]);
    const NON_CANONICAL_KEY_MESSAGE = "This save could not be sent safely. Reload the chart and try again. Nothing was saved.";
    for (const v of ["off", "on"] as const) {
      it(`(${v}) every variant of an EXISTING key, with its receipt present, sends nothing and reads no rollout, on the whole-setup submission and the identity command`, async () => {
        const runs = [
          ...variantsOf("save-key-0001").map((key) => () => actions.recordSetupSubmissionAction({ ...ROUTE_ARGS, machineId: UNIT_ID, modeKey: "multiplex", idempotencyKey: key, groups: [GROUP] })),
          ...variantsOf("pick-key-0001").map((key) => () => actions.recordBlockMachineIdentityAction({ ...ROUTE_ARGS, deviceId: UNIT_ID, modeKey: "multiplex", profileId: null, idempotencyKey: key })),
        ];
        for (const [i, run] of runs.entries()) {
          arrange(PUR); ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
          DB.rowsFor.treatment_setup_submissions = [{ id: "sub-1" }];
          expect(await run(), `variant ${i}`).toMatchObject({ ok: false, error: NON_CANONICAL_KEY_MESSAGE });
          expect(DB.calls, `variant ${i}`).toHaveLength(0);
          expect(ROLLOUT.reads, `variant ${i}`).toBe(0);
        }
      });
    }
  });
  describe("a retry whose block now stores ANOTHER unit", () => {
    beforeEach(() => {
      arrange(PUR);
      DB.rowsFor.session_blocks = [{ studio_machine_id: PUR_UNIT }];
    });
    it("whole-setup submission: a committed receipt for the key is REPLAYED, never refused, and the rollout is not read", async () => {
      for (const v of ["off", "error"] as const) {
        ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
        DB.rowsFor.treatment_setup_submissions = [{ id: "sub-1" }];
        const out = await PATHS[2]!.run(UNIT_ID, "multiplex");
        expect(out.error, v).not.toBe(XCELL_ROLLOUT_OFF_MESSAGE);
        expect(out.error, v).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
        expect(out.error, v).not.toBe(XCELL_RECEIPT_UNKNOWN_MESSAGE);
        expect(ROLLOUT.reads, v).toBe(0);
      }
    });
    it("whole-setup submission: NO receipt for the key is refused as before; a failed receipt read is refused as unknown, sending nothing", async () => {
      ROLLOUT.value = "off";
      DB.rowsFor.treatment_setup_submissions = [];
      const none = await PATHS[2]!.run(UNIT_ID, "multiplex");
      expect(none.error).toBe(XCELL_ROLLOUT_OFF_MESSAGE);
      DB.calls = []; DB.errorFor.treatment_setup_submissions = { message: "boom" };
      const unknown = await PATHS[2]!.run(UNIT_ID, "multiplex");
      expect(unknown.error).toBe(XCELL_RECEIPT_UNKNOWN_MESSAGE);
      expect(submissions()).toHaveLength(0);
    });
    it("the identity command cannot read its receipt, so its refusals never claim an earlier attempt saved nothing (the single group save keeps the definitive wording)", async () => {
      ROLLOUT.value = "off";
      const off = await PATHS[0]!.run(UNIT_ID, "multiplex");
      expect(off.error).toBe(XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN);
      ROLLOUT.value = "error";
      const err = await PATHS[0]!.run(UNIT_ID, "multiplex");
      expect(err.error).toBe(ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN);
      for (const m of [off.error, err.error]) { expect(m).toContain("reload the chart"); expect(m).not.toContain("Nothing was saved"); }
      expect(identityWrites()).toHaveLength(0);
      ROLLOUT.value = "off";
      expect((await PATHS[1]!.run(UNIT_ID, "multiplex")).error, "the single group save has no retry key, so it keeps the definitive wording").toBe(XCELL_ROLLOUT_OFF_MESSAGE);
    });
  });
});
