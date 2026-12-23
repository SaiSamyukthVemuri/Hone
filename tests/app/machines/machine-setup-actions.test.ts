import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { SETUP_GROUPS_MOVED } from "@/lib/machines/pending-setup";

// ===========================================================================
// MPX-03 — the server surface: identity is derived, ownership is never
// submitted, and the synthetic demo profile cannot reach production.
//
// The DATA PATH is proved against a real database in
// tests/db/machine-workflow-end-to-end.db.test.ts. What this file adds is the
// part that has no database in it: what the actions accept, what they refuse
// before touching a client, and what the synthetic gate does.
// ===========================================================================

const SESSION = vi.hoisted(() => ({
  current: null as null | {
    practitioner: { id: string; role: string };
    studio: { id: string };
  },
}));

/** A controllable stand-in for the Supabase client the actions build. */
const DB = vi.hoisted(() => ({
  rows: [] as unknown[],
  rpcResult: null as unknown,
  rpcError: null as null | { message: string; code?: string },
  selectError: null as null | { message: string },
  /**
   * PER-TABLE overrides, because some behaviour only exists when one read
   * fails and another succeeds.
   *
   * `from()` used to discard its argument, so every table shared one `rows`
   * and one `selectError` - which made "the inventory read failed but the
   * remembered selection read did not" untestable, and that is precisely the
   * state in which the loader asserted a machine had been DEREGISTERED when
   * its existence was merely unknown (Codex, d3e8b17b). Both fall back to the
   * shared fields, so existing cases are unaffected.
   */
  rowsFor: {} as Record<string, unknown[]>,
  errorFor: {} as Record<string, { message: string }>,
  readSequence: [] as Array<{ message: string; code?: string } | null>,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  /** Model the database's `retired_at is null` filter on the live-units read (off by default: older cases rely on the unfiltered fake). */
  filterRetired: false,
}));

/** Whether the studio has legacy xCell history (the offer's precondition); the default keeps every existing case as it was (no offer). */
const HISTORY = vi.hoisted(() => ({ value: false }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => SESSION.current,
  studioHasLegacyMachineHistory: async () => HISTORY.value,
}));

/**
 * The shared clinical-lineage assertion. Recorded rather than stubbed away,
 * because "the loader authorizes the route's client" is now a claim this file
 * has to be able to prove, not an implementation detail.
 */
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

/** The route values every loader call needs. */
const ROUTE = { clientId: "client-ana", sessionId: "session-1" };

vi.mock("server-only", () => ({}));
// The platform rollout is a database read through the service role; here it is a controlled value ("on" | "off" | "error").
const ROLLOUT = vi.hoisted(() => ({ value: "on" as "on" | "off" | "error", reads: 0 }));
vi.mock("@/lib/rollouts/charting-rollout", async (orig) => {
  const real = await orig<typeof import("@/lib/rollouts/charting-rollout")>();
  return { ...real, readChartingRollout: async () => { ROLLOUT.reads += 1; return ROLLOUT.value; }, chartingRolloutFor: async () => ROLLOUT.value === "on" };
});
// The client's last machine is its own query (a chain this fake does not model, which answered null before); here it is a controlled value.
const CLIENT_LAST = vi.hoisted(() => ({ value: null as { profileId: string | null; deviceId: string | null; modeKey: string | null } | null }));
vi.mock("@/lib/sessions/client-last-machine", () => ({ readClientLastMachine: async () => CLIENT_LAST.value }));
// The evidence for an xCell with no registered unit is its own query; here it is a controlled value.
const XCELL = vi.hoisted(() => ({ value: "none" as "used" | "removed" | "none" | "unknown", reads: 0, beside: [] as boolean[], mostly: false, mostlyReads: 0 }));
vi.mock("@/lib/machines/xcell-standing", () => ({ readXcellStanding: async (_studioId: string, besideOthers: boolean) => { XCELL.reads += 1; XCELL.beside.push(besideOthers); return XCELL.value; }, readMostlyOnXcell: async () => { XCELL.mostlyReads += 1; return XCELL.mostly; } }));
// The owner's machine switches (a database read as the signed-in user); here a controlled value for the xCell Pur switch, with Senior on and the
// default an enabled model. The default is "unavailable" (no settings), which is the old behaviour.
const SWITCH = vi.hoisted(() => ({ value: { available: false } as { available: false } | { available: true; enabled: boolean; seniorDefault?: true; seniorOff?: true } | { failed: true } }));
vi.mock("@/lib/machines/studio-machine-settings", async (orig) => ({
  ...(await orig<typeof import("@/lib/machines/studio-machine-settings")>()),
  readStudioMachineSwitches: async () => {
    const v = SWITCH.value;
    if ("failed" in v) return { kind: "failed" };
    if (!v.available) return { kind: "off" };
    return {
      kind: "on",
      settings: v.enabled
        ? { enabled: v.seniorOff ? ["dectro-apilus:xcell-pur"] : ["dectro-apilus:xcell-pur", "dectro-apilus:senior-3g"], defaultModel: v.seniorDefault ? "dectro-apilus:senior-3g" : "dectro-apilus:xcell-pur" }
        : { enabled: ["dectro-apilus:senior-3g"], defaultModel: "dectro-apilus:senior-3g" },
    };
  },
}));
vi.mock("@/lib/machines/studio-machine-rpc", () => ({ studioMachineRpc: async () => ({ data: null, error: null }) }));
const revalidatePathMock = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: revalidatePathMock }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      DB.calls.push({ fn, args });
      // THE BLOCK'S READINGS COME FROM A FUNCTION NOW (Codex, #860
      // 4305555264). `readingsForBlock` was a paginated table read; it is one
      // call to `setup_readings_for_block`, which is one statement and so one
      // MVCC snapshot.
      //
      // ANSWERED FROM THE SAME PER-TABLE FIELDS the cases already set, rather
      // than from a new one: it is still the readings read, and migrating
      // every case to a differently-named fixture would have changed what
      // those cases say while claiming only to move a fake.
      if (fn === "setup_readings_for_block") {
        // A SEQUENCE OF OUTCOMES for the retry cases: each call takes the next entry (an error, or null for success).
        if (DB.readSequence.length > 0) {
          const next = DB.readSequence.shift()!;
          if (next) return { data: null, error: next };
          return { data: DB.rowsFor.treatment_setup_readings ?? [], error: null };
        }
        const err = DB.errorFor.treatment_setup_readings ?? null;
        if (err) return { data: null, error: err };
        return {
          data: DB.rowsFor.treatment_setup_readings ?? [],
          error: null,
        };
      }
      return { data: DB.rpcResult, error: DB.rpcError };
    },
    from: (table: string) => {
      // THE RETRY-KEY LOOKUP (`setupSubmissionExists`): `.eq(block).eq(session)
      // .eq(key).limit(1)`, answered from this table's own rows - empty unless a case
      // says a submission already committed under the key.
      if (table === "treatment_setup_submissions") {
        const err = DB.errorFor[table] ?? null;
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  limit: async () => ({
                    data: err ? null : (DB.rowsFor[table] ?? []),
                    error: err,
                  }),
                }),
              }),
            }),
          }),
        };
      }
      const error = DB.errorFor[table] ?? DB.selectError;
      const rows = DB.rowsFor[table] ?? DB.rows;
      const result = async () => ({ data: error ? null : rows, error });
      // NO KEYSET MODELLING ANY MORE. This fake used to filter pages by `id`
      // exactly as the database does, because `readingsForBlock` paged over
      // it. That read is a single function call now, answered in `rpc` above,
      // so a page-filtering branch here would model a mechanism that no
      // longer exists.
      return {
        select: () => ({
          eq: () => ({
            // THE ROUTE BINDING IS NO LONGER A QUERY HERE. It was
            // `.eq(id).eq(session_id).limit(1)` issued before the readings
            // (Codex, #860 4298457378); `setup_readings_for_block` joins the
            // session instead, so the binding is a predicate on the read
            // itself. This branch stays for the other tables that use it.
            eq: () => ({
              limit: async () => ({ data: (table === "session_blocks" || table === "studio_machines" ? DB.rowsFor[table] : undefined) ?? [{ id: "block-1" }], error: null }),
            }),
            // THE DATABASE'S OWN FILTER for the live-units read: `listStudioMachines` asks for `retired_at is null`, so a retired row never comes back from it.
            is: () => ({ order: async () => (table === "studio_machines" && DB.filterRetired && !error ? { data: (rows as Array<{ retired_at?: unknown }>).filter((r) => r.retired_at == null), error } : result()) }),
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
const { MACHINE_CATALOGUE } = await import("@/lib/machines/catalogue");
const { ROLLOUT_UNAVAILABLE_MESSAGE } = await import("@/lib/rollouts/charting-rollout");

const ACTIONS_SRC = readFileSync(
  path.resolve(
    __dirname,
    "../../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
  ),
  "utf8",
);
const CODE = ACTIONS_SRC.split("\n")
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join("\n");

function signIn(studioId: string, practitionerId: string, role = "owner") {
  SESSION.current = {
    practitioner: { id: practitionerId, role },
    studio: { id: studioId },
  };
}

beforeEach(() => {
  HISTORY.value = false;
  SWITCH.value = { available: false };
  XCELL.value = "none";
  XCELL.reads = 0;
  XCELL.beside = [];
  XCELL.mostly = false;
  XCELL.mostlyReads = 0;
  ROLLOUT.value = "on";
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
  DB.filterRetired = false;
});

// ---------------------------------------------------------------------------

describe("ownership cannot be submitted", () => {
  it("loadMachineSetupContext accepts the ROUTE SUBJECT and no ownership", async () => {
    // This used to assert it accepted NO arguments at all, and that assertion
    // was itself the bug: with no client in scope the prior-setup read could
    // only ask "what was recorded in this STUDIO", which is the wrong record
    // in any studio with more than one client (Codex, 9c6fbbe5).
    //
    // The principle was never "accept nothing". It is "accept no AUTHORITY":
    // a caller may say which chart is open, because the server authorizes that
    // pair; it may not say who it is or which studio it belongs to.
    const body = readFileSync(
      path.resolve(
        __dirname,
        "../../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
      ),
      "utf8",
    );
    // The SIGNATURE: up to the return type, which is where the accepted
    // shape is fully stated. (Bracketing the whole function with `\n}` does
    // not work - the input type's own closing brace ends the match first,
    // which silently made an earlier version of this test assert nothing
    // about the body at all.)
    const sig = /export async function loadMachineSetupContext\(([\s\S]*?)\)\s*:\s*Promise/.exec(
      body,
    );
    expect(sig, "the loader's signature must be findable").not.toBeNull();
    // It takes the route subject...
    expect(sig![1]).toMatch(/clientId: string;/);
    expect(sig![1]).toMatch(/sessionId: string;/);
    // ...and still accepts no ownership of any kind.
    expect(sig![1]).not.toMatch(/studioId/);
    expect(sig![1]).not.toMatch(/practitionerId/);

    // ...and it authorizes that pair against the SERVER-derived studio.
    expect(body).toMatch(
      /assertSessionForClient\(\s*scope\.studioId,\s*input\.clientId,\s*input\.sessionId\s*\)/,
    );
  });

  it("each write action takes only what is being written", () => {
    expect(actions.rememberMachineSelectionAction.length).toBe(1);
    expect(actions.registerMachineAction.length).toBe(1);
    expect(actions.recordReadingsAction.length).toBe(1);
    expect(actions.retireMachineAction.length).toBe(1);
  });

  it("no action reads an ownership field out of its own input", () => {
    // The only studio id the module may touch is the one it derived through
    // `identity()`. An input-shaped ownership read is the defect.
    for (const shape of ["choice", "input"]) {
      expect(CODE).not.toMatch(
        new RegExp(`${shape}\\.(studioId|practitionerId)`),
      );
    }
    expect(CODE).toContain("getCurrentPractitionerWithStudio");
  });

  it("no exported action's parameter object declares an ownership field", () => {
    // Scoped per signature rather than over a loose slice of the file, so a
    // later return-type rename cannot silently widen what this reads.
    const signatures = [
      ...ACTIONS_SRC.matchAll(
        /export async function (\w+)\(([\s\S]*?)\)\s*:\s*Promise</g,
      ),
    ];
    expect(signatures.length).toBeGreaterThan(5);
    for (const [, name, params] of signatures) {
      expect(params, `${name} accepts a studio id`).not.toContain("studioId");
      expect(params, `${name} accepts a practitioner id`).not.toContain(
        "practitionerId",
      );
    }
  });

  it("the reading action sends no studio: the block determines it", () => {
    const body = CODE.slice(CODE.indexOf("export async function recordReadingsAction"));
    expect(body).not.toMatch(/p_studio_id/);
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

  it("an authenticated request gets ITS OWN scope, derived not supplied", async () => {
    signIn("studio-fett", "pract-owner-a");
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.scope).toEqual({
      studioId: "studio-fett",
      practitionerId: "pract-owner-a",
    });
  });

  it("switching session identity switches the scope, with no client input", async () => {
    signIn("studio-one", "pract-a");
    expect((await actions.loadMachineSetupContext(ROUTE)).scope?.studioId).toBe("studio-one");
    signIn("studio-two", "pract-b");
    expect((await actions.loadMachineSetupContext(ROUTE)).scope?.studioId).toBe("studio-two");
  });

  it("reports DATABASE persistence when the remembered read succeeds", async () => {
    signIn("studio-fett", "pract-owner-a");
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.persistence.kind).toBe("database");
    expect(ctx.persistence.persisted).toBe(true);
  });

  it("falls back to NO persistence when that read FAILS, rather than claiming it", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.selectError = { message: "connection reset" };
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.persistence.kind).toBe("none");
    // And the inventory read failing is reported as unreadable, not as empty.
    expect(ctx.inventoryReason).toMatch(/do not add a\s+duplicate/i);
  });

  it("an empty studio is reported as empty, not unreadable", async () => {
    signIn("studio-fett", "pract-owner-a");
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.inventoryReason).toMatch(/no machine registered yet/i);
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
    const r = await actions.registerMachineAction({
      profileId: "synthetic:demo-multineedle",
      displayName: "Room 1",
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("unauthenticated");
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
    // Nothing reached the database.
    expect(DB.calls).toEqual([]);
  });

  it("refuses an invented profile id", async () => {
    signIn("studio-fett", "pract-owner-a");
    const r = await actions.registerMachineAction({
      profileId: "acme:whatever",
      displayName: "Room 1",
    });
    expect(r.ok).toBe(false);
    expect(DB.calls).toEqual([]);
  });

  it("refuses an empty or over-long name before any write", async () => {
    signIn("studio-fett", "pract-owner-a");
    for (const name of ["", "   ", "x".repeat(81)]) {
      const r = await actions.registerMachineAction({
        profileId: "synthetic:demo-multineedle",
        displayName: name,
      });
      expect(r.ok).toBe(false);
    }
    expect(DB.calls).toEqual([]);
  });

  it("takes the contract VERSION from the server catalogue, never the client", () => {
    // A client-supplied version could register a unit against a contract that
    // does not exist, and every later reading would cite it.
    const body = CODE.slice(CODE.indexOf("export async function registerMachineAction"));
    expect(body).toContain("profileVersion: profile.version");
    expect(body).not.toMatch(/profileVersion: input\./);
  });
});

describe("the studio's one xCell: registration of the xCell Pur unit (HON-71)", () => {
  const PUR = "dectro-apilus:xcell-pur";
  const published = (modes: string[]) => modes.map((m) => ({ mode_key: m, machine_profile_version: 1 }));
  const purRow = (over: Record<string, unknown> = {}) => ({
    id: "22222222-2222-4222-8222-222222222222", studio_id: "studio-fett", machine_profile_id: PUR, machine_profile_version: 1,
    display_name: "Dectro xCell", installed_options: [], retired_at: null, ...over,
  });
  const wrote = () => DB.calls.some((c) => c.fn === "register_studio_machine");
  const LISTED_STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // synthetic
  const OTHER_STUDIO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // synthetic
  beforeEach(() => { ROLLOUT.value = "on"; }); // the cases below are about the registration rules; the gate cases set their own value

  it("registers it through the existing owner command once its contract is published and the studio has none", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [];
    DB.rpcResult = "33333333-3333-4333-8333-333333333333";
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r).toMatchObject({ ok: true, machineId: "33333333-3333-4333-8333-333333333333" });
    expect(wrote()).toBe(true);
  });

  it("UNPUBLISHED stays unregisterable: no contract rows, no write", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = [];
    DB.rowsFor.studio_machines = [];
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/No published field contract/);
    expect(wrote()).toBe(false);
  });

  it("a SECOND registration is refused with a clear message, and nothing is written", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [purRow()];
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "xCell second room" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/already has its Apilus xCell Pur registered/);
    expect(wrote()).toBe(false);
  });

  it("an unreadable inventory refuses too (it cannot be shown that none exists)", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.errorFor.studio_machines = { message: "connection reset" };
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r.ok).toBe(false);
    expect(wrote()).toBe(false);
  });

  it("a RETIRED xCell does not block a new one (the inventory read excludes retired units)", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = []; // listStudioMachines filters retired units in SQL
    DB.rpcResult = "44444444-4444-4444-8444-444444444444";
    expect((await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" })).ok).toBe(true);
  });

  it("the guard is specific to the xCell: another model's registration is not blocked by an existing xCell", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["flash", "microflash", "multiplex", "blend", "omniblend", "multiblend", "electrolysis"]).map((r) => ({ ...r, machine_profile_version: 3 }));
    DB.rowsFor.studio_machines = [purRow()];
    DB.rpcResult = "55555555-5555-4555-8555-555555555555";
    const r = await actions.registerMachineAction({ profileId: "dectro-apilus:senior-3g", displayName: "Room 2" });
    expect(r.ok).toBe(true);
  });

  it("the xCell's name is FIXED: a posted name is ignored, so the unique name index is the atomic one-per-studio guarantee", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [];
    DB.rpcResult = "88888888-8888-4888-8888-888888888888";
    expect((await actions.registerMachineAction({ profileId: PUR, displayName: "Room 4 laser" })).ok).toBe(true);
    const call = DB.calls.find((c) => c.fn === "register_studio_machine");
    expect(call?.args.p_display_name).toBe("Dectro xCell");
  });
  it("RACE: two owner tabs both pass the inventory read; the second insert hits the unique name index and gets the same clear message", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = []; // both tabs saw none
    DB.rpcError = { message: 'duplicate key value violates unique constraint "studio_machines_studio_display_name_uniq"', code: "23505" };
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r).toMatchObject({ ok: false, code: "rejected", error: "This studio already has its Apilus xCell Pur registered." });
  });
  it("RACE: an UNRELATED unique violation (23505 on another constraint) or a matching message without the code is NOT disguised", async () => {
    for (const err of [
      { message: 'duplicate key value violates unique constraint "some_other_uniq"', code: "23505" },
      { message: 'duplicate key value violates unique constraint "studio_machines_studio_display_name_uniq"', code: "42501" },
      { message: "already exists" },
    ]) {
      signIn("studio-fett", "pract-owner-a");
      DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
      DB.rowsFor.studio_machines = [];
      DB.rpcError = err;
      const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).not.toBe("This studio already has its Apilus xCell Pur registered.");
    }
  });
  it("RACE: another database error on the xCell is NOT disguised as 'already registered'", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [];
    DB.rpcError = { message: "Only the studio owner may register a machine.", code: "42501" };
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/Only the studio owner/);
  });
  it("a non-xCell model keeps the name the owner typed", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["flash", "microflash", "multiplex", "blend", "omniblend", "multiblend", "electrolysis"]).map((r) => ({ ...r, machine_profile_version: 3 }));
    DB.rowsFor.studio_machines = [];
    DB.rpcResult = "99999999-9999-4999-8999-999999999999";
    await actions.registerMachineAction({ profileId: "dectro-apilus:senior-3g", displayName: "Room 2" });
    expect(DB.calls.find((c) => c.fn === "register_studio_machine")?.args.p_display_name).toBe("Room 2");
  });
  it("ROLLOUT GATE: off means nobody, and the refusal is the generic one, before any contract or inventory read", async () => {
    ROLLOUT.value = "off";
    signIn(LISTED_STUDIO, "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = []; // unpublished too: the generic gate message must win, so the gate ran first
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toMatch(/not offered yet/);
      expect(r.error).not.toMatch(/No published field contract|allowlist|studio/i);
    }
    expect(wrote()).toBe(false);
  });
  it("ROLLOUT GATE: a studio the rollout is OFF for is refused by the action even though the form was forged and the contract is published", async () => {
    ROLLOUT.value = "off";
    signIn(OTHER_STUDIO, "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [];
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/not offered yet/);
    expect(wrote()).toBe(false);
  });
  it("ROLLOUT GATE: a studio the rollout is ON for may register it", async () => {
    ROLLOUT.value = "on";
    signIn(LISTED_STUDIO, "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [];
    DB.rpcResult = "66666666-6666-4666-8666-666666666666";
    expect((await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" })).ok).toBe(true);
  });
  it("ROLLOUT GATE: an unpublished contract is refused even when the rollout is on", async () => {
    ROLLOUT.value = "on";
    signIn(LISTED_STUDIO, "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = [];
    DB.rowsFor.studio_machines = [];
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/No published field contract/);
  });
  it("ROLLOUT GATE: another model is not affected by the gate (3G registers with the gate unset)", async () => {
    ROLLOUT.value = "off";
    signIn(OTHER_STUDIO, "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["flash", "microflash", "multiplex", "blend", "omniblend", "multiblend", "electrolysis"]).map((r) => ({ ...r, machine_profile_version: 3 }));
    DB.rowsFor.studio_machines = [];
    DB.rpcResult = "77777777-7777-4777-8777-777777777777";
    expect((await actions.registerMachineAction({ profileId: "dectro-apilus:senior-3g", displayName: "Room 2" })).ok).toBe(true);
  });
  it("ROLLOUT OFF: the xCell is refused with the generic not-offered message and nothing is written", async () => {
    ROLLOUT.value = "off";
    signIn(OTHER_STUDIO, "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [];
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r).toMatchObject({ ok: false, code: "rejected" });
    if (!r.ok) expect(r.error).toMatch(/not offered yet/);
    expect(wrote()).toBe(false);
  });
  it("ROLLOUT READ FAILED: a retryable refusal that is NOT 'not offered', and nothing is written", async () => {
    ROLLOUT.value = "error";
    signIn(LISTED_STUDIO, "pract-owner-a");
    DB.rowsFor.machine_profile_mode_contract = published(["multiplex"]);
    DB.rowsFor.studio_machines = [];
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r).toMatchObject({ ok: false, code: "unknown" });
    if (!r.ok) expect(r.error).toMatch(/try again/i);
    expect(wrote()).toBe(false);
  });

});

describe("the prior-setup read is scoped to the ROUTE CLIENT, not the studio", () => {
  // The defect this replaced: latestRecordedSetup took only a studio id, so in
  // a studio with more than one client the panel showed whichever block was
  // newest - another client's settings as guidance for this one (Codex,
  // 9c6fbbe5). PR #286 had already removed studio-only scoping from the WRITES
  // in this directory for the same reason.
  beforeEach(() => {
    LINEAGE.calls.length = 0;
    LINEAGE.throws = null;
  });

  it("AUTHORIZES the route client against the server-derived studio", async () => {
    signIn("studio-fett", "pract-owner-a");
    await actions.loadMachineSetupContext(ROUTE);
    expect(LINEAGE.calls).toEqual([
      {
        // The studio is NOT taken from the caller: it is the signed-in one.
        studioId: "studio-fett",
        clientId: "client-ana",
        sessionId: "session-1",
      },
    ]);
  });

  it("refuses rather than reading when the session is not this client's", async () => {
    signIn("studio-fett", "pract-owner-a");
    LINEAGE.throws = new Error("Session does not belong to this client.");
    await expect(
      actions.loadMachineSetupContext(ROUTE),
    ).rejects.toThrow(/does not belong to this client/);
  });

  it("asks the database for THIS CLIENT's latest setup, by name", async () => {
    signIn("studio-fett", "pract-owner-a");
    DB.calls.length = 0;
    await actions.loadMachineSetupContext(ROUTE);
    const call = DB.calls.find((c) => c.fn === "latest_setup_for_client");
    expect(
      call,
      "the prior setup must be read through the client-scoped function",
    ).toBeTruthy();
    expect(call!.args).toMatchObject({
      p_studio_id: "studio-fett",
      p_client_id: "client-ana",
    });
  });

  it("never reads the readings table with a studio-only filter again", () => {
    // A source pin, because the old shape was a plain filtered select and
    // would typecheck perfectly if someone reintroduced it.
    const src = readFileSync(
      path.resolve(__dirname, "../../../lib/machines/machine-queries.ts"),
      "utf8",
    );
    const fn = /export async function latestRecordedSetup[\s\S]*?\n}/.exec(src);
    expect(fn).not.toBeNull();
    expect(fn![0]).toContain("latest_setup_for_client");
    expect(fn![0]).toMatch(/clientId/);
  });
});

// ===========================================================================
// THE WHOLE-SAVE PATH — one Save, one call, one retry key.
//
// Several separate record_treatment_setup_group calls could not be atomic,
// could not see a channel claimed by two groups, and could not be retried
// after a lost response (Codex, #860 6157725545).
// `record_treatment_setup_submission` is the command; these are the claims
// about the SERVER SURFACE in front of it.
//
// THE RETRY KEY IS THE THING MOST WORTH GUARDING. If it is dropped anywhere
// between the form and the RPC the feature is silently inert: every retry
// becomes a new save and a lost response duplicates an immutable capture.
// This lane has already shipped one field the wrapper never forwarded
// (`priorUnitNames`, Codex 2351742d), so the forwarding is asserted, not
// assumed.
// ===========================================================================

/** A studio, a signed-in owner and one registered synthetic device. */
function synthDevice() {
  vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  signIn("studio-fett", "pract-owner-a", "owner");
  DB.rows = [
    {
      id: "dev-1",
      studio_id: "studio-fett",
      machine_profile_id: "synthetic:demo-multineedle",
      machine_profile_version: 2,
      display_name: "Room 1",
      installed_options: [],
      retired_at: null,
    },
  ];
}

const READING = (value: number) => ({
  stageKey: null,
  fieldKey: "current",
  value: { kind: "value" as const, value },
  observationSource: "practitioner-entered" as const,
});

// THE PUBLICATION GATE (HON-81; Sam: the new Junior modes appear only once they can save). The picker list AND the server save path both
// offer a 3G first-slice mode only when its contract row is published; a failed read fails CLOSED for those profiles only.
describe("a 3G first-slice mode is offered, and saved, only once its contract is published", () => {
  const JUN = "dectro-apilus:junior-3g";
  const junior = () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rows = [{ id: "dev-j", studio_id: "studio-fett", machine_profile_id: JUN, machine_profile_version: 3, display_name: "Apilus Junior 3G", installed_options: [], retired_at: null }];
  };
  const contract = (...modes: string[]) => { DB.rowsFor.machine_profile_mode_contract = modes.map((mode_key) => ({ mode_key, machine_profile_version: 3 })); };
  const juniorModes = (ctx: Awaited<ReturnType<typeof actions.loadMachineSetupContext>>) =>
    ctx.catalogue.find((p) => p.profileId === JUN && p.version === 3)!.modes.filter((m) => m.availability === "active").map((m) => m.key);
  const save = (modeKey: string) => actions.recordSetupSubmissionAction({
    ...ROUTE, blockId: "block-1", machineId: "dev-j", modeKey, idempotencyKey: "save-key-0001",
    groups: [{ groupKey: "g1", newGroupRef: null, channels: [], readings: [{ stageKey: null, fieldKey: "hf_pulse_time", value: { kind: "value" as const, value: 0.12 }, observationSource: "practitioner-entered" as const }] }],
  });
  const sent = () => DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity");

  it("before publication the picker lists Junior's three published modes; after it, all five", async () => {
    junior();
    contract("blend", "electrolysis", "flash");
    expect(juniorModes(await actions.loadMachineSetupContext(ROUTE))).toEqual(["flash", "blend", "electrolysis"]);
    contract("blend", "electrolysis", "flash", "omniblend", "thermolysis");
    expect(juniorModes(await actions.loadMachineSetupContext(ROUTE))).toEqual(["thermolysis", "flash", "blend", "omniblend", "electrolysis"]);
  });

  it("a failed contract read offers no Junior mode, and leaves xCell Pur exactly as catalogued", async () => {
    junior();
    DB.errorFor.machine_profile_mode_contract = { message: "read failed" };
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(juniorModes(ctx)).toEqual([]);
    const pur = (c: readonly { profileId: string }[]) => c.filter((p) => p.profileId === "dectro-apilus:xcell-pur");
    expect(pur(ctx.catalogue)).toEqual(pur(synthetic.catalogueForRuntime()));
  });

  it("REGISTRATION before publication: a Junior registers on its three published modes; with none published, or a failed read, it is refused", async () => {
    // The code is live before the two new Junior contracts (published-offer.ts), so registration must not demand them (Codex P2 on #1780).
    const register = () => actions.registerMachineAction({ profileId: JUN, displayName: "Room 3" });
    const wrote = () => DB.calls.filter((c) => c.fn === "register_studio_machine");
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rowsFor.studio_machines = [];
    DB.rpcResult = "88888888-8888-4888-8888-888888888888";
    contract("blend", "electrolysis", "flash");
    const ok = await register();
    expect(ok.ok, ok.ok ? "" : ok.error).toBe(true);
    expect(wrote()).toHaveLength(1);
    contract();
    const none = await register();
    expect(none.ok).toBe(false);
    expect(none.ok ? "" : none.error).toMatch(/No published field contract covers/);
    DB.errorFor.machine_profile_mode_contract = { message: "read failed" };
    expect((await register()).ok).toBe(false);
    expect(wrote(), "neither refusal reached the database").toHaveLength(1);
  });

  it("the SAVE path refuses an unpublished mode before anything is sent, and sends once it is published", async () => {
    junior();
    contract("blend", "electrolysis", "flash");
    DB.rpcResult = { submission_id: "sub-1", groups: 1, readings: 1, reused: false };
    const refused = await save("thermolysis");
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.error).toBe("That machine does not offer that mode.");
    expect(sent()).toHaveLength(0);
    DB.errorFor.machine_profile_mode_contract = { message: "read failed" };
    expect((await save("thermolysis")).ok, "a failed read refuses too").toBe(false);
    expect(sent()).toHaveLength(0);
    delete DB.errorFor.machine_profile_mode_contract;
    contract("blend", "electrolysis", "flash", "omniblend", "thermolysis");
    const out = await save("thermolysis");
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(sent()).toHaveLength(1);
    expect((sent()[0]!.args.p_groups as Array<{ readings: Array<Record<string, unknown>> }>)[0]!.readings[0]).toMatchObject({ field_key: "hf_pulse_time", value: "0.12", decimals: 2 });
  });
});

describe("recordSetupSubmissionAction sends ONE call for the whole save", () => {
  it("sends every group, with its own channels, in one RPC", async () => {
    synthDevice();
    DB.rpcResult = {
      submission_id: "sub-1",
      groups: 2,
      readings: 2,
      reused: false,
    };
    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0001",
      groups: [
        { groupKey: "g1", newGroupRef: null, channels: [1, 2], readings: [READING(120)] },
        { groupKey: "g2", newGroupRef: null, channels: [3], readings: [READING(80)] },
      ],
    });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);

    const calls = DB.calls.filter(
      (c) => c.fn === "record_setup_submission_with_identity",
    );
    // ONE CALL. Two would mean the atomicity this exists for was never
    // obtained, whatever the command does.
    expect(calls).toHaveLength(1);
    // And NOT through the per-group command.
    expect(
      DB.calls.filter((c) => c.fn === "record_treatment_setup_group"),
    ).toHaveLength(0);

    const args = calls[0]!.args as Record<string, unknown>;
    expect(args.p_block_id).toBe("block-1");
    expect(args.p_studio_machine_id).toBe("dev-1");
    expect(args.p_mode_key).toBe("galvanic");
    // THE KEY REACHES THE DATABASE. Dropped anywhere along the way, every
    // retry becomes a new save.
    expect(args.p_idempotency_key).toBe("save-key-0001");

    const groups = args.p_groups as Array<Record<string, unknown>>;
    expect(groups).toHaveLength(2);
    expect(groups[0]!.group_key).toBe("g1");
    expect(groups[0]!.channels).toEqual([1, 2]);
    expect(groups[1]!.group_key).toBe("g2");
    expect(groups[1]!.channels).toEqual([3]);
  });

  it("DERIVES unit and precision for every group, never taking the caller's", async () => {
    synthDevice();
    DB.rpcResult = { submission_id: "sub-1", groups: 1, readings: 1, reused: false };
    await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0002",
      groups: [{ groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] }],
    });
    const args = DB.calls.find(
      (c) => c.fn === "record_setup_submission_with_identity",
    )!.args as Record<string, unknown>;
    const readings = (args.p_groups as Array<Record<string, unknown>>)[0]!
      .readings as Array<Record<string, unknown>>;
    // The machine's own unit, from the contract the DEVICE is registered
    // against - not from the payload, which has no field for it.
    expect(readings[0]!.native_unit).toBeTruthy();
    expect(typeof readings[0]!.decimals).toBe("number");
    // Sent as a STRING so a recorded zero and the machine's precision survive
    // JSON, exactly as the per-group command does it.
    expect(readings[0]!.value).toBe("120");
  });

  it("refuses the WHOLE save when any group has an impossible field", async () => {
    // Validated before anything is sent: the command would refuse the save
    // too, which is correct, but she should not wait for a round trip to be
    // told something this process already knew.
    synthDevice();
    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0003",
      groups: [
        { groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] },
        {
          groupKey: "g2",
          newGroupRef: null,
          channels: [2],
          readings: [
            {
              stageKey: null,
              fieldKey: "not_a_real_field",
              value: { kind: "value" as const, value: 3 },
              observationSource: "practitioner-entered" as const,
            },
          ],
        },
      ],
    });
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/not_a_real_field/);
    // NOTHING WAS SENT. A refusal that had already issued the call would have
    // recorded the first group.
    expect(
      DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity"),
    ).toHaveLength(0);
  });

  it("reports a REUSED submission as reused, not as a fresh save", async () => {
    // The caller cannot otherwise tell a retry that was absorbed from a save
    // that wrote, and the two are different facts about the record.
    synthDevice();
    DB.rpcResult = {
      submission_id: "sub-1",
      groups: 2,
      readings: 5,
      reused: true,
    };
    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0004",
      groups: [{ groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] }],
    });
    expect(out.ok).toBe(true);
    expect(out.reused).toBe(true);
    // THE DATABASE'S OWN TALLY, not the one group that was sent: a reused
    // submission reports what the ORIGINAL save recorded.
    expect(out.captures).toBe(2);
    expect(out.written).toBe(5);
  });

  it("refuses a save that reports no submission id", async () => {
    // A deployment where the migration has not been applied, or an older
    // function still resolving, returns something else entirely. Casting it
    // would report a successful save with an undefined capture.
    synthDevice();
    DB.rpcResult = { nothing: true };
    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0005",
      groups: [{ groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] }],
    });
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toMatch(/cannot be confirmed/i);
  });

  it("refuses an empty save, and a group with no readings", async () => {
    synthDevice();
    expect(
      (
        await actions.recordSetupSubmissionAction({
          ...ROUTE,
          blockId: "block-1",
          machineId: "dev-1",
          modeKey: "galvanic",
          idempotencyKey: "save-key-0006",
          groups: [],
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await actions.recordSetupSubmissionAction({
          ...ROUTE,
          blockId: "block-1",
          machineId: "dev-1",
          modeKey: "galvanic",
          idempotencyKey: "save-key-0007",
          groups: [{ groupKey: "g1", newGroupRef: null, channels: [], readings: [] }],
        })
      ).ok,
    ).toBe(false);
  });

  it("requires a signed-in practitioner", async () => {
    SESSION.current = null;
    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0008",
      groups: [{ groupKey: "g1", newGroupRef: null, channels: [], readings: [READING(1)] }],
    });
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.code).toBe("unauthenticated");
  });

  it("takes no studio, so none can be forged", () => {
    const src = readFileSync(
      path.resolve(
        __dirname,
        "../../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
      ),
      "utf8",
    );
    const body = src
      .slice(src.indexOf("export async function recordSetupSubmissionAction"))
      .split("\n}\n")[0]!;
    expect(body).not.toMatch(/studioId:\s*input\./);
    expect(body).not.toMatch(/p_studio_id/);
  });
});

describe("THE VALIDATION IS SHARED, not copied", () => {
  // A second implementation of a clinical validation rule is a second place
  // for it to drift, and this feature has corrected that exact defect three
  // times. THREE server paths now record machine settings: the per-group
  // command, the whole-save command, and the INITIAL save that creates the
  // treatment area and its settings in one transaction - and the third lives
  // in a DIFFERENT module, which is why the validator moved to lib/.
  const read = (rel: string) =>
    readFileSync(path.resolve(__dirname, "../../..", rel), "utf8").replace(
      /^\s*(\/\/|\*|\/\*).*$/gm,
      " ",
    );

  const SETUP_ACTIONS =
    "app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts";
  const BLOCK_ACTIONS =
    "app/(app)/clients/[id]/sessions/[sessionId]/block-actions.ts";
  const VALIDATOR = "lib/machines/validate-submitted-readings.ts";

  it("calls the reading validator ONLY from lib/, and never from an action", () => {
    // Counted ACROSS the three files rather than within one, which is the
    // claim that actually matters now that the paths span two modules. The
    // previous version of this test counted inside machine-setup-actions only
    // and would have been satisfied by a second copy in block-actions.
    //
    // THE EXACT COUNT WAS A PROXY, AND IT EXPIRED (Codex, #860 4309004312).
    // This asserted the shared validator calls `validateReading` EXACTLY ONCE,
    // as a stand-in for "there is one implementation of the rule". Carrying
    // the group's channels into it needs TWO calls - one for the first named
    // channel, one per remaining channel, because a later out-of-range channel
    // must be refused too - and the intent is untouched by that: the rule is
    // still defined in exactly one place and still called from exactly one
    // module.
    //
    // So the COUNT is bounded rather than pinned, and the load-bearing half -
    // zero calls from either action - stays exact. Pinning a number that the
    // implementation may legitimately change forces the next person to either
    // contort the code or quietly weaken the test, and this lane has done the
    // second of those before.
    const perFile = [SETUP_ACTIONS, BLOCK_ACTIONS, VALIDATOR].map((f) => ({
      f,
      hits: (read(f).match(/validateReading\(/g) ?? []).length,
    }));
    expect(
      perFile.find((p) => p.f === VALIDATOR)!.hits,
      "the shared validator does not call the reading validator at all",
    ).toBeGreaterThan(0);
    for (const p of perFile.filter((x) => x.f !== VALIDATOR)) {
      expect(
        p.hits,
        `${p.f} must not call validateReading itself`,
      ).toBe(0);
    }
  });

  it("and NOTHING outside lib/machines calls it, which is the anti-copy claim", () => {
    // THE CLAIM THE COUNT WAS STANDING IN FOR, asserted directly: a second
    // call site anywhere in app/ or components/ is a second place for a
    // clinical validation rule to drift, and this feature has corrected that
    // exact defect three times. A tree walk rather than a list of three files,
    // because a fourth recording path would not be on the list.
    const walk = (rel: string): string[] => {
      const abs = path.resolve(__dirname, "../../..", rel);
      const out: string[] = [];
      for (const e of readdirSync(abs, { withFileTypes: true })) {
        if (e.name === "node_modules" || e.name.startsWith(".")) continue;
        const next = `${rel}/${e.name}`;
        if (e.isDirectory()) out.push(...walk(next));
        else if (/\.tsx?$/.test(e.name)) out.push(next);
      }
      return out;
    };
    const offenders = [...walk("app"), ...walk("components")].filter((rel) =>
      /validateReading\(/.test(read(rel)),
    );
    expect(
      offenders,
      "a surface outside lib/ calls the reading validator itself",
    ).toEqual([]);
    // ANTI-VACUITY: the walk and the matcher both work.
    expect(walk("app").length).toBeGreaterThan(50);
    expect(/validateReading\(/.test(read(VALIDATOR))).toBe(true);
  });

  it("is reached by ALL THREE recording paths", () => {
    const setup = read(SETUP_ACTIONS);
    for (const fn of ["recordReadingsAction", "recordSetupSubmissionAction"]) {
      const body = setup.slice(setup.indexOf(`export async function ${fn}`)).split(
        "\n}\n",
      )[0]!;
      expect(
        body,
        `${fn} must validate through the shared helper`,
      ).toMatch(/validateSubmittedReadings\(/);
    }
    // The INITIAL save, in the other module. It had NO validator at all until
    // the type checker exposed its input shape - and the database would not
    // have covered the gap, because `stale_profile_version` compares the
    // DEVICE's registered contract version against the catalogue's and the
    // command only ever sees the device's.
    const block = read(BLOCK_ACTIONS);
    const create = block.slice(
      block.indexOf("export async function createTreatmentAreaWithEntryAction"),
      block.indexOf("export type UpdateAreaWithEntryInput"),
    );
    expect(create).toMatch(/validateSubmittedReadings\(/);
  });

  it("DERIVES unit and precision there, and nowhere else", () => {
    expect(read(VALIDATOR)).toMatch(/nativeUnit: checked\.field\.unit/);
    expect(read(VALIDATOR)).toMatch(/decimals: checked\.field\.decimals/);
  });
});

describe("the connected wrapper forwards the whole SAVE", () => {
  // The same failure class as the context-forwarding guard above, on the path
  // that matters most: a dropped `idempotencyKey` makes idempotency silently
  // inert, and nothing fails until a lost response duplicates a capture.
  const CONNECTED = readFileSync(
    path.resolve(
      __dirname,
      "../../../components/machines/machine-first-setup-connected.tsx",
    ),
    "utf8",
  ).replace(/^\s*(\/\/|\*|\/\*).*$/gm, " ");

  it("calls the SAVE action, not the per-group one", () => {
    expect(CONNECTED).toMatch(/recordSetupSubmissionAction\(/);
    expect(CONNECTED).not.toMatch(/recordReadingsAction\(/);
  });

  it("passes the form's input through WHOLE, rather than rebuilding it", () => {
    // Rebuilding is how a field gets dropped. Spreading the object means a
    // new field cannot be forgotten here.
    //
    // IT USED TO REQUIRE THE BARE `(input)`, which stopped being true when
    // the route ids were added: the wrapper now sends `{ ...input, clientId,
    // sessionId }` because the panel knows which block it is charting but
    // does not get to say whose chart that is (Codex, #860 4297032712). That
    // is still a pass-through — it ADDS the two ids the page owns and
    // enumerates nothing from the form — so the rule this test exists for is
    // unchanged and only its spelling moved.
    expect(CONNECTED).toMatch(
      /recordSetupSubmissionAction\(\{\s*\.\.\.input,\s*clientId,\s*sessionId,(\s*expectedUpdatedAt: blockVersion \?\? null,)?\s*\}\)/,
    );
    // AND IT STILL DOES NOT REBUILD: naming any of the form's own fields here
    // is how one of them gets dropped on the next change.
    for (const field of ["blockId:", "machineId:", "modeKey:", "groups:"]) {
      expect(
        CONNECTED.includes(`recordSetupSubmissionAction({\n        ${field}`),
        `${field} must not be enumerated at the call site`,
      ).toBe(false);
    }
  });

  it("returns the reuse flag and the counts to the form", () => {
    // Without these the form cannot distinguish "saved" from "already saved",
    // and would report a fresh capture for an absorbed retry.
    for (const field of ["reused", "captures", "written"]) {
      expect(CONNECTED, `${field} must reach the form`).toContain(field);
    }
  });
});

describe("the entry form holds the key across retries", () => {
  const ENTRY = readFileSync(
    path.resolve(
      __dirname,
      "../../../components/machines/machine-reading-entry.tsx",
    ),
    "utf8",
  ).replace(/^\s*(\/\/|\*|\/\*).*$/gm, " ");

  it("takes the key from the state machine, never minting one inline", () => {
    // `crypto.randomUUID()` called directly at the call site would mint a new
    // key per attempt, which is exactly the defect that makes a retry a
    // duplicate. It may only be the MINTER passed to keyForSave.
    expect(ENTRY).toMatch(/keyForSave\(save,/);
    const direct = ENTRY.match(/crypto\.randomUUID\(\)/g) ?? [];
    expect(direct.length, "the key must come from keyForSave").toBe(1);
    expect(ENTRY).toMatch(/keyForSave\(save, mintKey \?\? \(\(\) => crypto\.randomUUID\(\)\)\)/);
  });

  it("sends it as the save's idempotency key", () => {
    expect(ENTRY).toMatch(/idempotencyKey: key/);
  });

  it("sends ONE call, not one per group", () => {
    // The loop is gone. A `for` over the submissions here would reintroduce
    // every state the atomic command removed.
    const submit = ENTRY.slice(ENTRY.indexOf("async function submit()")).split(
      "\n  }\n",
    )[0]!;
    expect(submit).not.toMatch(/for\s*\(/);
    expect((submit.match(/await onRecord\(/g) ?? []).length).toBe(1);
  });
});

describe("reading metadata is DERIVED from the profile, never accepted", () => {
  // The caller may say which field and what it read. The field's native unit
  // and precision are machine facts, so an earlier shape that accepted them
  // let a crafted request persist a permanent row claiming the wrong unit.
  it("refuses a field the profile does not have", async () => {
    // The device below is registered against the synthetic profile, so the
    // runtime catalogue has to contain it - i.e. the gate must be open. Both
    // conditions, because the gate now requires a local stack as well as the
    // flag.
    vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rows = [
      {
        id: "dev-1",
        studio_id: "studio-fett",
        machine_profile_id: "synthetic:demo-multineedle",
        // VERSION 2, tracking the synthetic contract. Pinned at 1 this fixture
        // made the test below fail on the VERSION-MISMATCH refusal instead of
        // the unknown-field one it was written for - a refusal arriving for
        // the wrong reason proves nothing about the rule under test.
        machine_profile_version: 2,
        display_name: "Room 1",
        installed_options: [],
        retired_at: null,
      },
    ];
    const out = await actions.recordReadingsAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      groupKey: "g1",
      newGroupRef: null,
      channels: [],
      readings: [
        {
          stageKey: null,
          fieldKey: "not_a_real_field",
          value: { kind: "value", value: 3 },
          observationSource: "practitioner-entered",
        },
      ],
    });
    expect(out.ok).toBe(false);
    // The message now comes from lib/machines/validate-reading.ts rather than
    // from a hand-rolled check at the call site, which is the improvement: one
    // validator decides what a field is, for every caller. It quotes the field
    // with single quotes, so assert the parts rather than my old wording.
    expect(out.ok ? "" : out.error).toMatch(/has no field/i);
    expect(out.ok ? "" : out.error).toMatch(/not_a_real_field/);
  });

  it("accepts no unit or precision from the caller, by type and by source", () => {
    // The submission type has no nativeUnit/decimals at all, so this is a
    // compile-time guarantee as well as a runtime one. Pinned on the source so
    // a future widening is a visible decision.
    //
    // THE DERIVATION MOVED to lib/machines/validate-submitted-readings.ts
    // when a third recording path in another module needed it; the assertion
    // that it HAPPENS lives with it, in the suite above. What stays here is
    // the type-level half, which is where this test's name points.
    const src = readFileSync(
      path.resolve(__dirname, "../../../lib/machines/machine-queries.ts"),
      "utf8",
    );
    const sub = /export type ReadingSubmission = \{[\s\S]*?\n\};/.exec(src);
    expect(sub).not.toBeNull();
    expect(sub![0]).not.toMatch(/nativeUnit/);
    expect(sub![0]).not.toMatch(/decimals/);

    // THE DERIVATION NOW LIVES IN lib/, because a THIRD recording path - the
    // initial save, in block-actions.ts - needed the same validator and a
    // rule reachable from one module only is a rule that holds on some paths
    // and not others. These assertions followed it rather than being dropped.
    const validator = readFileSync(
      path.resolve(__dirname, "../../../lib/machines/validate-submitted-readings.ts"),
      "utf8",
    );
    // The unit and precision come off the field the VALIDATOR resolved, not
    // off anything the caller sent and not off a descriptor re-derived at the
    // call site. `checked` is validateReading's successful outcome.
    expect(validator).toMatch(/nativeUnit: checked\.field\.unit/);
    expect(validator).toMatch(/decimals: checked\.field\.decimals/);
    expect(validator).toMatch(/validateReading\(/);
    // Validated against the DEVICE's registered version, so a stale
    // registration is refused rather than captured under today's contract.
    expect(validator).toMatch(/version: device\.profileVersion/);
  });
});

describe("the synthetic demo profile cannot reach production", () => {
  // The local stack is now part of the gate (reason 4), so the baseline that
  // SHOULD be enabled has to state it. A bare flag is no longer sufficient,
  // which is itself asserted below.
  const LOCAL_URL = "http://127.0.0.1:54321";
  const base = {
    HONE_SYNTHETIC_MACHINE_PROFILE: "1",
    NEXT_PUBLIC_SUPABASE_URL: LOCAL_URL,
  } as unknown as NodeJS.ProcessEnv;

  it("is OFF when the flag is absent", () => {
    expect(synthetic.syntheticProfileEnabled({} as unknown as NodeJS.ProcessEnv)).toBe(false);
  });

  it("is OFF for any value other than exactly '1'", () => {
    for (const v of ["0", "true", "yes", "", " 1", "1 "]) {
      expect(
        synthetic.syntheticProfileEnabled({
          HONE_SYNTHETIC_MACHINE_PROFILE: v,
          NEXT_PUBLIC_SUPABASE_URL: LOCAL_URL,
        } as unknown as NodeJS.ProcessEnv),
        `value ${JSON.stringify(v)} must not enable it`,
      ).toBe(false);
    }
  });

  it("is ON with the exact flag against a local stack", () => {
    expect(synthetic.syntheticProfileEnabled(base)).toBe(true);
  });

  // -----------------------------------------------------------------------
  // REASON 3 — every deployment signal, by name.
  // -----------------------------------------------------------------------
  it.each([
    ["VERCEL", "1"],
    ["VERCEL_ENV", "production"],
    ["VERCEL_ENV", "preview"],
    ["VERCEL_ENV", "development"],
    ["AWS_REGION", "us-east-1"],
    ["AWS_EXECUTION_ENV", "AWS_Lambda_nodejs20.x"],
    ["KUBERNETES_SERVICE_HOST", "10.0.0.1"],
  ])("is OFF in a deployed runtime EVEN IF the flag leaked there: %s=%s", (k, v) => {
    // The whole point: the flag is a demo affordance, not a feature switch, so
    // a leaked environment variable in a deployment must change nothing.
    expect(
      synthetic.syntheticProfileEnabled({
        ...base,
        [k]: v,
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  // -----------------------------------------------------------------------
  // REASON 4 — an independent second lock, so reason 3 is not load-bearing
  // alone. A deployed Hone never points at loopback.
  // -----------------------------------------------------------------------
  it.each([
    ["absent", undefined],
    ["a hosted Supabase project", "https://abcdefgh.supabase.co"],
    ["a pooler host", "postgresql://u:p@x.pooler.example.com:5432/postgres"],
    ["some other remote host", "https://db.example.com"],
  ])("is OFF when NEXT_PUBLIC_SUPABASE_URL is %s", (_label, url) => {
    const env = { HONE_SYNTHETIC_MACHINE_PROFILE: "1" } as Record<string, string>;
    if (url !== undefined) env.NEXT_PUBLIC_SUPABASE_URL = url;
    expect(
      synthetic.syntheticProfileEnabled(env as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it("a production-shaped environment is refused by EACH lock independently", () => {
    // Belt and braces stated as a test: neither lock is allowed to be the only
    // thing standing between a leaked flag and a real deployment.
    const deployedAndHosted = {
      HONE_SYNTHETIC_MACHINE_PROFILE: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
    } as unknown as NodeJS.ProcessEnv;
    expect(synthetic.syntheticProfileEnabled(deployedAndHosted)).toBe(false);
    // deployment signal only
    expect(
      synthetic.syntheticProfileEnabled({
        ...base,
        VERCEL_ENV: "production",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
    // hosted Supabase only
    expect(
      synthetic.syntheticProfileEnabled({
        HONE_SYNTHETIC_MACHINE_PROFILE: "1",
        NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it("NODE_ENV=production no longer closes the gate, and that is the point", () => {
    // THE ONE SHAPE THIS GATE DELIBERATELY ADMITS THAT THE OLD ONE REFUSED.
    //
    // `next start` sets NODE_ENV=production (node_modules/next/dist/bin/next),
    // and Playwright's webServer runs `next build && next start`, so EVERY
    // browser run was NODE_ENV=production and the old gate closed before it
    // ever read the flag. The browser spec's gate-open half could therefore
    // never execute while still reporting green.
    //
    // NODE_ENV says how the code was BUILT, not where it is RUNNING, and only
    // the second question is a safety question. A local production-mode build
    // pointed at 127.0.0.1 is the e2e server and nothing else: anything truly
    // deployed trips reason 3, reason 4, or both — asserted directly above.
    expect(
      synthetic.syntheticProfileEnabled({
        ...base,
        NODE_ENV: "production",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
    // ...but NODE_ENV alone still cannot open it without the local stack.
    expect(
      synthetic.syntheticProfileEnabled({
        HONE_SYNTHETIC_MACHINE_PROFILE: "1",
        NODE_ENV: "production",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it("keeps the deployed-runtime predicate identical to the four it copies", () => {
    // Five private copies of a safety predicate is a drift risk, recorded as a
    // follow-up rather than collapsed here (that would mean editing four files
    // owned by other lanes mid-sprint). This pins them equal meanwhile: if any
    // one gains a signal the others lack, this fails and names it.
    const root = path.resolve(__dirname, "../../..");
    const peers = [
      "lib/email/e2e-fake-resend.ts",
      "lib/stripe/e2e-fake-guard.ts",
      "lib/reliability/e2e-route-fault.ts",
      "lib/google-calendar/e2e/fake-google-guard.ts",
      "lib/machines/synthetic-profile.ts",
    ];
    const signals = peers.map((rel) => {
      const src = readFileSync(path.join(root, rel), "utf8");
      const fn = /function deployedEnvironmentSignal\([\s\S]*?\n}/.exec(src);
      expect(fn, `${rel} must define deployedEnvironmentSignal`).not.toBeNull();
      return [rel, [...fn![0].matchAll(/env\.([A-Z_]+)/g)].map((m) => m[1]).join(",")] as const;
    });
    const mine = signals.find(([r]) => r === "lib/machines/synthetic-profile.ts")![1];
    for (const [rel, sig] of signals) {
      expect(sig, `${rel} has drifted from the shared shape`).toBe(mine);
    }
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
    // The REAL profiles that are active on their own merits (HON-8's first slice): the gate neither adds nor removes them. Pinned by
    // id so a stray activation of any other real profile still fails here, and so these two are never read as synthetic.
    const realActiveIds = realBefore.filter((p) => p.availability === "active").map((p) => p.profileId).sort();
    expect(realActiveIds).toEqual(["dectro-apilus:junior-3g", "dectro-apilus:senior-3g", "dectro-apilus:xcell-pur"]);
    const on = synthetic.catalogueForRuntime(base);
    const fixtures = on.filter((p) => p.profileId.startsWith("synthetic:"));
    expect(fixtures.map((p) => p.profileId).sort()).toEqual(expectedSyntheticIds);
    expect(fixtures.every((p) => p.availability === "active")).toBe(true);
    // Exact real entries, not merely an ID prefix or a catalogue length:
    // no replacement, mutation, dropped profile or extra active real profile.
    const realOn = on.filter((p) => !p.profileId.startsWith("synthetic:"));
    expect(realOn).toEqual(realBefore);
    realOn.forEach((profile, index) => expect(profile).toBe(MACHINE_CATALOGUE[index]));
    expect(on.filter((p) => p.availability === "active").map((p) => p.profileId).sort())
      .toEqual([...expectedSyntheticIds, ...realActiveIds].sort());

    const closedEnvironments = [
      ["absent flag", {}],
      ["disabled flag", { ...base, HONE_SYNTHETIC_MACHINE_PROFILE: "0" }],
      ["non-exact flag", { ...base, HONE_SYNTHETIC_MACHINE_PROFILE: "true" }],
      ["missing local target", { HONE_SYNTHETIC_MACHINE_PROFILE: "1" }],
      ["hosted target", { ...base, NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co" }],
      ["Vercel", { ...base, VERCEL: "1" }],
      ["Vercel preview", { ...base, VERCEL_ENV: "preview" }],
      ["AWS region", { ...base, AWS_REGION: "eu-west-1" }],
      ["AWS runtime", { ...base, AWS_EXECUTION_ENV: "AWS_Lambda_nodejs" }],
      ["Kubernetes", { ...base, KUBERNETES_SERVICE_HOST: "10.0.0.1" }],
    ] as const;
    for (const [label, env] of closedEnvironments) {
      const off = synthetic.catalogueForRuntime(env as NodeJS.ProcessEnv);
      expect(off, label).toEqual(realBefore);
      expect(off.some((p) => p.profileId.startsWith("synthetic:")), label).toBe(false);
      // Gate closed: no synthetic identity, and the only active profiles are the real ones that are active regardless of the gate.
      expect(off.filter((p) => p.availability === "active").map((p) => p.profileId).sort(), label).toEqual(realActiveIds);
      off.forEach((profile, index) => expect(profile, label).toBe(MACHINE_CATALOGUE[index]));
    }
    expect(MACHINE_CATALOGUE).toEqual(realBefore);
  });

  it("offers a synthetic xCell Pro profile only to the configured QA studio on the exact sandbox database", async () => {
    const { MACHINE_CATALOGUE } = await import("@/lib/machines/catalogue");
    const { offerPublishedModesOnly } = await import("@/lib/machines/published-offer");
    const { planContractPublication } = await import("@/lib/machines/contract-publication");
    const qaStudio = "bbb00000-0000-4000-8000-000000000001";
    const env = {
      NEXT_PUBLIC_SUPABASE_URL: "https://ilchljxdcmizltvnjptz.supabase.co",
      HONE_QA_XCELL_PRO_STUDIO_ID: qaStudio,
      VERCEL_ENV: "production",
    } as unknown as NodeJS.ProcessEnv;
    const proId = "dectro-apilus:xcell-pro";
    const qaProfiles = synthetic.catalogueForRuntime(env, qaStudio);
    expect(qaProfiles.find((profile) => profile.profileId === proId)).toMatchObject({
      manufacturer: "Synthetic",
      model: "xCell Pro",
      availability: "active",
    });
    const unpublished = offerPublishedModesOnly(qaProfiles, new Map()).find((profile) => profile.profileId === proId)!;
    expect(unpublished.modes).not.toHaveLength(0);
    expect(unpublished.modes.every((mode) => mode.availability === "blocked")).toBe(true);
    const contracts = planContractPublication(qaProfiles).publish.filter((row) => row.p_machine_profile_id === proId);
    expect(contracts.map((row) => row.p_mode_key)).toEqual(["blend", "thermolysis"]);
    const published = offerPublishedModesOnly(qaProfiles, new Map([[proId, contracts.map((row) => row.p_mode_key)]]));
    expect(published.find((profile) => profile.profileId === proId)?.modes.every((mode) => mode.availability === "active")).toBe(true);
    expect(planContractPublication().publish.some((row) => row.p_machine_profile_id === proId)).toBe(false);
    const otherStudio = "bbb00000-0000-4000-8000-000000000002";
    expect(synthetic.catalogueForRuntime(env, otherStudio)).toBe(MACHINE_CATALOGUE);
    expect(synthetic.catalogueForRuntime({ ...env, HONE_QA_XCELL_PRO_STUDIO_ID: undefined }, qaStudio)).toBe(MACHINE_CATALOGUE);
    expect(synthetic.catalogueForRuntime({ ...env, NEXT_PUBLIC_SUPABASE_URL: "https://production-example.supabase.co" }, qaStudio)).toBe(MACHINE_CATALOGUE);
  });

  it("the second model DISAGREES with the first, which is its whole purpose", () => {
    // A second fixture that merely existed would make every switching proof
    // vacuous: with disjoint field keys a stale draft LOOKS cleared whether or
    // not anything cleared it, because the new form has no box to show the old
    // value in. These three facts are what make the dropdown's behaviour
    // falsifiable, so they are asserted rather than left to the fixture.
    const single = synthetic.SYNTHETIC_SINGLE_PROBE;
    const multi = synthetic.SYNTHETIC_DEMO_PROFILE;

    const fieldsOf = (p: typeof single) =>
      new Map(p.modes[0]!.fields.map((f) => [f.key, f]));
    const a = fieldsOf(multi);
    const b = fieldsOf(single);

    // 1. A SHARED KEY, so a carried-over value would be visible.
    expect([...b.keys()]).toContain("current");
    expect([...a.keys()]).toContain("current");
    // 2. ...at a DIFFERENT unit and precision, so a stale label is detectable.
    expect(b.get("current")!.unit).not.toBe(a.get("current")!.unit);
    expect(b.get("current")!.decimals).not.toBe(a.get("current")!.decimals);
    // 3. A key unique to the second model, so "the other model's fields are
    //    gone" is distinguishable from "they were relabelled".
    expect([...b.keys()]).toContain("pulse_width");
    expect([...a.keys()]).not.toContain("pulse_width");

    // And the structural contrast: one has channels, the other has none, so
    // the channel-group path and the simple path are both reachable.
    expect(multi.channels?.count).toBeGreaterThan(0);
    expect(single.channels).toBeUndefined();
    // Different mode keys, so a seed hardcoding one mode fails loudly.
    expect(single.modes[0]!.key).not.toBe(multi.modes[0]!.key);
  });

  it("the second model's TWO MODES disagree, so a mode switch is falsifiable", () => {
    // THE SAME ARGUMENT AS THE TEST ABOVE, one level down. That one makes a
    // change of UNIT falsifiable; this one makes a change of MODE falsifiable,
    // and they are different paths: a mode switch keeps the device, the
    // profile and the version fixed and moves only the field contract.
    //
    // IT ALSO GUARDS A BRANCH THAT WOULD OTHERWISE BE UNREACHABLE. The panel
    // renders its mode picker only when a unit offers more than one mode, so
    // while every profile carried exactly one, `machine-mode-picker` could not
    // appear in any browser run. If someone later trims this profile back to a
    // single mode, that branch silently stops being exercised and the e2e
    // mode-switch step starts passing for the wrong reason - so the count is
    // asserted here rather than assumed by the spec.
    const single = synthetic.SYNTHETIC_SINGLE_PROBE;
    expect(single.modes.length, "the mode picker needs a choice to render").toBeGreaterThan(1);

    const byKey = new Map(single.modes.map((m) => [m.key, m]));
    const blend = byKey.get("blend")!;
    const therm = byKey.get("thermolysis")!;
    expect(blend, "blend must stay - existing tests read modes[0]").toBeDefined();
    expect(therm).toBeDefined();
    expect(single.modes[0]!.key, "blend stays first").toBe("blend");

    const f = (m: typeof blend) => new Map(m.fields.map((x) => [x.key, x]));
    const a = f(blend);
    const b = f(therm);

    // 1. A SHARED KEY, so a value typed under one mode would be VISIBLE in the
    //    other's box if anything failed to discard it.
    expect([...a.keys()]).toContain("current");
    expect([...b.keys()]).toContain("current");
    // 2. ...at a different unit AND precision, so a stale label is detectable
    //    and the recording command's scale rule can actually bite.
    expect(b.get("current")!.unit).not.toBe(a.get("current")!.unit);
    expect(b.get("current")!.decimals).not.toBe(a.get("current")!.decimals);
    // 3. A key unique to EACH mode, so "gone" and "relabelled" are different
    //    observations in both directions.
    expect([...a.keys()]).toContain("pulse_width");
    expect([...b.keys()]).not.toContain("pulse_width");
    expect([...b.keys()]).toContain("intensity");
    expect([...a.keys()]).not.toContain("intensity");

    // NEITHER MODE IS GATED ON AN INSTALLED OPTION, or `supportedModes` would
    // filter it out on a unit seeded with none and the picker would not render
    // however many modes the profile declares.
    for (const m of single.modes) {
      expect(m.requiresInstalledOption, `${m.key} must need no option`).toBeUndefined();
      expect(m.availability, `${m.key} must be active to be offered`).toBe("active");
    }
  });

  it("the second model is also explicitly synthetic, never a borrowed family", () => {
    // `family` is the field a reader trusts to say what a profile IS. Both
    // demo profiles previously declared `Permanence/GEMM-16` because the
    // vocabulary was closed to real families; that put a false claim in a
    // shipped fixture.
    for (const p of [synthetic.SYNTHETIC_DEMO_PROFILE, synthetic.SYNTHETIC_SINGLE_PROBE]) {
      expect(p.manufacturer).toBe("Synthetic");
      expect(p.family).toBe("Synthetic/Demo");
      expect(p.model).toMatch(/demo/i);
    }
  });

  it("names itself synthetic, so it cannot be mistaken for a real unit", () => {
    expect(synthetic.SYNTHETIC_DEMO_PROFILE.manufacturer).toBe("Synthetic");
    expect(synthetic.SYNTHETIC_DEMO_PROFILE.model).toMatch(/demo/i);
    expect(synthetic.SYNTHETIC_DEMO_PROFILE.evidence[0]!.establishes).toMatch(
      /NOTHING about any real machine/i,
    );
  });

  it("is server-only, so a client bundle cannot import the gate", () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../../lib/machines/synthetic-profile.ts"),
      "utf8",
    );
    expect(src.startsWith('import "server-only";')).toBe(true);
  });
});

describe("the module stays out of the clinical record", () => {
  it("touches no clinical table directly", () => {
    // It legitimately builds a Supabase client now - the storage exists - so
    // what matters is what it does with it: commands only, never a raw read or
    // write of a treatment record.
    //
    // THIS ASSERTION USED TO BE A BARE SUBSTRING SEARCH for each table name
    // over the whole file, which is a different and much weaker claim than it
    // appears. It fails on any mention of the word - a prose comment, or the
    // import path "@/lib/sessions/session-lineage" - while a genuine
    // `.from("sessions")` buried in a template string would read the same to
    // it. So it is now anchored to what actually constitutes touching a table,
    // over comment-stripped source.
    const code = CODE.split("\n")
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join("\n");
    for (const table of [
      "session_blocks",
      "electrolysis_entries",
      "laser_entries",
      "sessions",
      "clients",
      "treatment_setup_readings",
    ]) {
      expect(code, `must not select from ${table}`).not.toMatch(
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
    // Via the data layer, so the action file itself names none directly.
    expect(rpcs).toEqual([]);
    expect(CODE).toContain("@/lib/machines/machine-queries");
  });
});

// ---------------------------------------------------------------------------
// AN UNREADABLE INVENTORY IS NOT A DEREGISTRATION.
//
// `listStudioDevices` returns an EMPTY device array with source "unreadable"
// when the read itself fails. The loader passed that empty array to
// `resolveSelection`, which then reported the stored machine as "no longer
// registered to this studio" - a claim derived from missing data rather than
// from evidence. studio-devices' own header already states the distinction
// ("emptiness here means nothing about the studio") (Codex, d3e8b17b).
// ---------------------------------------------------------------------------
describe("an unreadable inventory does not accuse the stored machine", () => {
  const REMEMBERED = [
    { default_machine_id: "room-9", default_machine_mode: null },
  ];

  it("reports that the selection could not be CONFIRMED, not that it is gone", async () => {
    signIn("studio-1", "pract-1");
    DB.rowsFor.practitioners = REMEMBERED;
    DB.errorFor.studio_machines = { message: "connection reset" };

    const ctx = await actions.loadMachineSetupContext(ROUTE);

    expect(ctx.rememberedUnavailable?.deviceId).toBe("room-9");
    expect(ctx.rememberedUnavailable?.reason).toMatch(/could not be (read|confirmed)/i);
    // THE DEFECT, as an assertion: the stored unit must not be called
    // deregistered on the strength of a failed read.
    expect(ctx.rememberedUnavailable?.reason).not.toMatch(/no longer registered/i);
    expect(ctx.remembered, "nothing may be selected on unverified ground").toBeNull();
  });

  it("CONTROL: when the inventory IS readable and the unit is absent, it says so", async () => {
    // Without this, the assertion above could pass because the loader never
    // produces the deregistration wording at all.
    signIn("studio-1", "pract-1");
    DB.rowsFor.practitioners = REMEMBERED;
    DB.rowsFor.studio_machines = []; // read succeeded; the studio has none

    const ctx = await actions.loadMachineSetupContext(ROUTE);

    expect(ctx.rememberedUnavailable?.deviceId).toBe("room-9");
    expect(ctx.rememberedUnavailable?.reason).toMatch(/no longer registered/i);
  });

  it("a readable inventory containing the unit selects it normally", async () => {
    // The third leg: proving the unreadable branch is not swallowing the
    // ordinary path.
    signIn("studio-1", "pract-1");
    DB.rowsFor.practitioners = REMEMBERED;
    DB.rowsFor.studio_machines = [
      {
        id: "room-9",
        studio_id: "studio-1",
        machine_profile_id: "synthetic:demo",
        machine_profile_version: 1,
        display_name: "Room 9",
        installed_options: [],
        retired_at: null,
      },
    ];

    const ctx = await actions.loadMachineSetupContext(ROUTE);
    // Either it resolves as ready, or it is withheld for a stated reason - but
    // never silently both null, which would mean the stored choice vanished.
    expect(
      ctx.remembered !== null || ctx.rememberedUnavailable !== null,
      "a stored selection must always be either usable or explained",
    ).toBe(true);
  });
});

describe("a RETIRED remembered machine is named as retired, not as missing", () => {
  it("says it was taken out of service, with its name", async () => {
    // `resolveSelection`'s own retired branch cannot fire from the loader: a
    // retired unit is absent from the device list it searches, so it reported
    // "no longer registered to this studio" - saying the unit does not exist
    // when it does. The loader now names it through machinesByIds, which has
    // no retired filter, and corrects the wording (Codex, 27061e88).
    signIn("studio-1", "pract-1");
    DB.rowsFor.practitioners = [
      { default_machine_id: "room-9", default_machine_mode: null },
    ];
    DB.rowsFor.studio_machines = [
      { id: "room-9", display_name: "Room 9", retired_at: "2026-10-01T00:00:00Z" },
    ];

    const ctx = await actions.loadMachineSetupContext(ROUTE);

    expect(ctx.rememberedUnavailable?.deviceId).toBe("room-9");
    expect(ctx.rememberedUnavailable?.reason).toMatch(/out of service/i);
    expect(ctx.rememberedUnavailable?.reason).toContain("Room 9");
    // THE DEFECT: it must not claim the unit is gone from the studio.
    expect(ctx.rememberedUnavailable?.reason).not.toMatch(/no longer registered/i);
  });
});

// ===========================================================================
// THE LOADER READS WHAT IS ALREADY RECORDED — in the SAME round trip.
//
// Folded into `loadMachineSetupContext` rather than a second action call, and
// that is not a micro-optimisation: the panel loads on demand precisely
// because an extra server-action POST to this route broke two browser specs.
// repeat-client-fast-charting classifies any POST without an idempotencyKey as
// a source re-read, and conditional-numbing-notes lost its save to a racing
// round trip. A second call for the captures would reintroduce exactly that.
// ===========================================================================

describe("a failed recorded-captures read is reported, not flattened", () => {
  // THE DEFECT (Codex, #860 4290452722). `readingsForBlock` fails CLOSED - it
  // returns ok:false rather than a partial list - and the loader turned that
  // into `[]`, which is byte-identical to "this treatment has nothing
  // recorded". The surface then rendered nothing, and nothing is an invitation
  // to record again: a second immutable capture, indistinguishable in the
  // record from a genuine mid-treatment change.
  //
  // THREE STATES, not two, and the third is the one that was missing:
  // captures exist, no captures exist, and the question could not be answered.

  it("reports unavailable when the read fails", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.errorFor.treatment_setup_readings = { message: "connection reset" };

    const ctx = await actions.loadMachineSetupContext({
      ...ROUTE,
      blockId: "block-1",
    });

    expect(ctx.recordedSetupUnavailable).toBe(true);
    // AND THE CHART STILL WORKS. A failed cosmetic read must not cost her the
    // treatment - the degradation was never the defect, the LIE was.
    expect(ctx.recordedSetup).toEqual([]);
  });

  it("does NOT report unavailable when the block simply has nothing", async () => {
    // The ordinary empty case must stay empty, or every first capture would
    // carry a warning about a failure that did not happen.
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rowsFor.treatment_setup_readings = [];

    const ctx = await actions.loadMachineSetupContext({
      ...ROUTE,
      blockId: "block-1",
    });

    expect(ctx.recordedSetupUnavailable).toBe(false);
    expect(ctx.recordedSetup).toEqual([]);
  });

  it("does NOT report unavailable in CREATE mode, where there is no block", async () => {
    // A third state again: no block means nothing is recorded against it and
    // nothing failed. Reporting a failure here would warn her on every new
    // treatment area.
    signIn("studio-fett", "pract-owner-a", "owner");
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.recordedSetupUnavailable).toBe(false);
  });
});

describe("the prior-unit suggestion fails CLOSED when the remembered-machine read fails", () => {
  // THE DEFECT (Codex, #1240 4408610747): a failed read of the practitioner's
  // remembered machine was caught into `persistence`, leaving `remembered` and
  // `rememberedUnavailable` both null - which the suggestion reads as "nothing
  // is remembered" and so offered the previous visit's unit beside a choice
  // that may well exist. A failed read is "could not tell", not "none".
  const DEVICE = {
    id: "room-9",
    studio_id: "studio-1",
    machine_profile_id: synthetic.SYNTHETIC_DEMO_PROFILE.profileId,
    machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version,
    display_name: "Room 9",
    installed_options: [],
    retired_at: null,
  };
  const PRIOR = [
    {
      session_block_id: "block-0",
      machine_profile_id: synthetic.SYNTHETIC_DEMO_PROFILE.profileId,
      machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version,
      mode_key: "galvanic",
      group_key: "g1",
      channels: [],
      stage_key: null,
      field_key: "current",
      value_numeric: 100,
      absence_reason: null,
      native_unit: "µA",
      decimals: 0,
      revision: 1,
      capture_id: "cap-0",
      studio_machine_id: "room-9",
      observation_source: "practitioner-entered",
      recorded_at: "2026-10-01T10:00:00Z",
    },
  ];

  function arrange() {
    vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    signIn("studio-1", "pract-1");
    DB.rowsFor.studio_machines = [DEVICE];
    DB.rpcResult = PRIOR;
  }
  afterEach(() => vi.unstubAllEnvs());

  it("CONTROL: with the read answering 'nothing remembered', the previous unit IS offered", async () => {
    arrange();
    DB.rowsFor.practitioners = [{ default_machine_id: null, default_machine_mode: null }];
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.suggestedMachine?.deviceId).toBe("room-9");
  });

  it("offers NOTHING when the remembered-machine read fails", async () => {
    arrange();
    DB.errorFor.practitioners = { message: "connection reset" };
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.suggestedMachine).toBeNull();
    // and the existing honest statement stays: nothing is claimed as kept
    expect(ctx.remembered).toBeNull();
  });
});

describe("previous-treatment guidance excludes the session being charted", () => {
  // THE DEFECT (Codex, #860 4289974654): `latest_setup_for_client` filtered on
  // client and studio and returned the newest capture, so a setup recorded in
  // the session ON SCREEN came back as "Previous treatment" - under copy that
  // says it is reference only and not today's entries.
  //
  // ASSERTED ON THE RPC ARGUMENTS, because that is where the claim lives. The
  // SQL exclusion is proved against a real database in
  // tests/db/machine-workflow-end-to-end; what can only be checked HERE is
  // that the action hands the authorized route session down rather than
  // omitting it or inventing one.
  it("passes the ROUTE's sessionId as the exclusion", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    await actions.loadMachineSetupContext(ROUTE);

    const call = DB.calls.find((c) => c.fn === "latest_setup_for_client");
    expect(call, "the guidance lookup was not called at all").toBeTruthy();
    expect(call!.args.p_exclude_session_id).toBe(ROUTE.sessionId);
    // AND THE OTHER TWO SCOPES ARE STILL THERE. A fix that dropped the client
    // scoping while adding the session one would re-open the defect this
    // function was repaired for earlier: another client's newer reading shown
    // as guidance.
    expect(call!.args.p_client_id).toBe(ROUTE.clientId);
    expect(call!.args.p_studio_id).toBe("studio-fett");
  });

  it("sends a REAL session id, not a placeholder", async () => {
    // Guards the shape of the fix rather than its presence: passing null or
    // an empty string would satisfy "a third argument exists" while excluding
    // nothing, and `is distinct from null` excludes no row.
    signIn("studio-fett", "pract-owner-a", "owner");
    await actions.loadMachineSetupContext(ROUTE);
    const call = DB.calls.find((c) => c.fn === "latest_setup_for_client");
    expect(call!.args.p_exclude_session_id).toBeTruthy();
    expect(typeof call!.args.p_exclude_session_id).toBe("string");
  });
});

describe("readingsForBlockAction reports a DEFINITIVE refusal apart from a transient failure", () => {
  const input = { ...ROUTE, blockId: "block-1" };

  it("not signed in is an ACCESS refusal", async () => {
    expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false, refused: "access" });
  });

  it("a refused route (the session is not this client's, or a lineage lookup error) is UNAVAILABLE, not an accusation of access", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    const { SessionLineageError } = await import("@/lib/sessions/session-lineage");
    LINEAGE.throws = new SessionLineageError("Treatment session not found.");
    try {
      expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false, refused: "unavailable" });
    } finally {
      LINEAGE.throws = null;
    }
  });

  it("the database's not-found for the block (deleted in another tab) is UNAVAILABLE", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.errorFor.treatment_setup_readings = { message: "Unknown treatment block for this session.", code: "P0002" } as never;
    expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false, refused: "unavailable" });
  });

  it("an insufficient-privilege error from the database is an ACCESS refusal", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.errorFor.treatment_setup_readings = { message: "permission denied", code: "42501" } as never;
    expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false, refused: "access" });
  });

  // ONE retry of the (STABLE, side-effect-free) read, only for a CODE-LESS error.
  const readCalls = () => DB.calls.filter((c) => c.fn === "setup_readings_for_block").length;
  it("RETRY: a code-less error then success returns the readings (no failure for the caller), after exactly two reads", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.readSequence = [{ message: "FetchError: socket hang up" }, null];
    const out = await actions.readingsForBlockAction(input);
    expect(out.ok).toBe(true);
    expect(readCalls()).toBe(2);
  });

  it("RETRY: two code-less failures are reported as a failure (not a refusal), after exactly two reads", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.readSequence = [{ message: "Unexpected token < in JSON" }, { message: "Unexpected token < in JSON" }];
    expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false });
    expect(readCalls()).toBe(2);
  });

  it("RETRY NEGATIVE CONTROL: a CODED error is a definite database answer and is never retried", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.readSequence = [{ message: "boom", code: "XX000" }, null];
    expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false });
    expect(readCalls(), "one read only").toBe(1);
    DB.calls = [];
    DB.readSequence = [{ message: "denied", code: "42501" }, null];
    expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false, refused: "access" });
    expect(readCalls()).toBe(1);
  });

  it("NEGATIVE CONTROL: a transient database failure is NOT a refusal", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.errorFor.treatment_setup_readings = { message: "connection reset", code: "08006" } as never;
    expect(await actions.readingsForBlockAction(input)).toEqual({ ok: false });
  });
});

describe("loadMachineSetupContext reads the block's recorded captures", () => {
  const READING_ROW = {
    // THE KEYSET CURSOR. The complete read pages by `id`, so a row without one
    // cannot be paged past and the read fails closed rather than guessing -
    // which is the behaviour, not an inconvenience of the fixture.
    id: "rd-0001",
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
    recorded_at: "2026-10-14T14:00:00Z",
    recorded_by_practitioner_id: "pract-owner-a",
  };

  it("returns them when a block is being charted", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rowsFor = { treatment_setup_readings: [READING_ROW] };
    const ctx = await actions.loadMachineSetupContext({
      clientId: "client-1",
      sessionId: "session-1",
      blockId: "block-1",
    });
    expect(ctx.recordedSetup).toHaveLength(1);
    expect(ctx.recordedSetup[0]!.fieldKey).toBe("current");
    expect(ctx.recordedSetup[0]!.captureId).toBe("cap-1");
  });

  it("returns NONE without a block, which in create mode is simply true", async () => {
    // The block has no row yet, so nothing is recorded against it. The read
    // must not happen at all rather than returning something arbitrary.
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rowsFor = { treatment_setup_readings: [READING_ROW] };
    const ctx = await actions.loadMachineSetupContext({
      clientId: "client-1",
      sessionId: "session-1",
    });
    expect(ctx.recordedSetup).toEqual([]);
  });

  it("degrades to EMPTY when the read fails, rather than losing the chart", async () => {
    // This surface is reassurance. A failed cosmetic read must not cost her
    // the machine panel, so it must not throw.
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.errorFor = { treatment_setup_readings: { message: "boom" } };
    const ctx = await actions.loadMachineSetupContext({
      clientId: "client-1",
      sessionId: "session-1",
      blockId: "block-1",
    });
    expect(ctx.recordedSetup).toEqual([]);
    // And the rest of the context still resolved.
    expect(ctx.scope).not.toBeNull();
  });

  it("asks for the recorded unit's NAME too, in ONE lookup", async () => {
    // A treatment recorded on a unit that has since been retired is exactly
    // the case that must still name it, and only the server can see one.
    // `machinesByIds` has no retired filter; the device list does.
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rowsFor = {
      treatment_setup_readings: [READING_ROW],
      studio_machines: [
        {
          id: "dev-1",
          studio_id: "studio-fett",
          machine_profile_id: "synthetic:demo-multineedle",
          machine_profile_version: 2,
          display_name: "Room 9 unit",
          installed_options: [],
          retired_at: "2026-10-01T00:00:00Z",
        },
      ],
    };
    const ctx = await actions.loadMachineSetupContext({
      clientId: "client-1",
      sessionId: "session-1",
      blockId: "block-1",
    });
    expect(ctx.unitNames["dev-1"]).toBe("Room 9 unit");
  });

  it("reads the captures through ONE round trip, with no second action", () => {
    // Source-pinned, because the cost this avoids is invisible in a unit test:
    // the fix is that `loadMachineSetupContext` takes the block id, so there
    // is no separate call to make.
    const src = readFileSync(
      path.resolve(
        __dirname,
        "../../../components/machines/machine-first-setup-connected.tsx",
      ),
      "utf8",
    ).replace(/^\s*(\/\/|\*|\/\*).*$/gm, " ");
    expect(src).toMatch(
      /loadMachineSetupContext\(\{\s*clientId,\s*sessionId,\s*blockId\s*\}\)/,
    );
    // AND OPENING THE PANEL COSTS ONE ROUND TRIP, which is the claim —
    // not that the identifier never appears.
    //
    // The wrapper now DOES call `readingsForBlockAction`, but after a
    // successful SAVE, to refresh what is recorded (Codex, #860
    // 4300386011): the entry form seeds its group identities from that
    // snapshot, and a stale one made a change meant for g2 land as a g1
    // revision after a switch away and back. That is a different moment
    // from opening, and the original assertion — a bare "this identifier
    // must not appear" — would have forbidden the fix rather than the
    // defect it was written against.
    //
    // So the claim is scoped to the OPEN path: the loader's own callback
    // must not make a second read.
    const openBody = src.slice(
      src.indexOf("const open = useCallback("),
      src.indexOf("if (!ctx) {"),
    );
    expect(openBody.length, "the open callback was not found").toBeGreaterThan(0);
    expect(
      openBody,
      "opening the panel must cost ONE round trip",
    ).not.toMatch(/readingsForBlockAction/);
    // The post-save refresh is the only other call, and it lives in the
    // record closure.
    // COUNTED AS CALLS, not as occurrences of the name. Raising the count
    // to 2 would have passed on a file containing one call and one TYPE
    // reference (`Awaited<ReturnType<typeof mod.readingsForBlockAction>>`),
    // which is exactly what this file now has — a looser claim than the one
    // intended.
    expect(
      (src.match(/mod\.readingsForBlockAction\(/g) ?? []).length,
      "exactly one read outside the loader: the post-save refresh",
    ).toBe(1);
  });
});

const STALE_ROW = {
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

// ---------------------------------------------------------------------------
// THE STALENESS REFUSAL APPLIES TO A REVISE, NOT TO A NEW GROUP
// (Codex, #860 4305780322; narrowed by ops01 once identities became
// server-issued)
// ---------------------------------------------------------------------------
//
// THE ORIGINAL DEFECT. A form minted the next group key from the snapshot it
// had loaded, so two page loads that both added a group both chose the same
// key and the second capture became a REVISION of the first - two probe sets
// merged into one timeline, only the second reading as current.
//
// THE REFUSAL SHIPPED FIRST, as detection: capture the recorded set at draft
// build, re-read at submit, refuse if it moved. Then `mint_setup_group_keys`
// made the collision impossible, and that changed what the refusal is FOR.
//
// A NEW GROUP CAN NO LONGER COLLIDE. Its key is issued by the database under
// a block-wide lock, so a draft built from a stale snapshot still lands as its
// own distinct group. Refusing it would cost a practitioner a reload in a case
// where nothing can go wrong, and a guard that cries wolf gets ignored.
//
// A REVISE FROM A MOVED SNAPSHOT STILL MEANS SOMETHING. She decided to record
// a change relative to the setup she was looking at; if that set has moved,
// her baseline moved with it. Nothing is lost either way - captures are
// append-only - but being told to look again is the honest answer.
describe("the staleness refusal, narrowed to the revise path", () => {
  it("a NEW group from a stale draft is ACCEPTED, and reaches the database", async () => {
    synthDevice();
    // The draft was built when only g1 existed; g2 has landed since.
    DB.rowsFor.treatment_setup_readings = [
      { ...STALE_ROW, group_key: "g1" },
      { ...STALE_ROW, group_key: "g2" },
    ];
    DB.rpcResult = {
      submission_id: "sub-new",
      groups: 1,
      readings: 1,
      reused: false,
    };

    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-stale-new",
      expectedGroupKeys: ["g1"],
      groups: [
        {
          groupKey: null,
          newGroupRef: "g2",
          channels: [1],
          readings: [READING(120)],
        },
      ],
    });

    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    const calls = DB.calls.filter(
      (c) => c.fn === "record_setup_submission_with_identity",
    );
    expect(calls, "the save was refused, or never reached the command").toHaveLength(1);
    // AND IT ASKED FOR AN IDENTITY rather than naming one. The placeholder
    // collides with the key another tab has already used - which is exactly
    // the case that used to merge two probe sets - and it is now harmless
    // precisely because the database will not take it as a name.
    const groups = (calls[0]!.args as Record<string, unknown>)
      .p_groups as Array<Record<string, unknown>>;
    expect(groups[0]!.new_group_ref).toBe("g2");
    expect(
      "group_key" in groups[0]!,
      "a new group must not carry a group_key at all - a JSON null still counts as present",
    ).toBe(false);
  });

  it("a REVISE from a moved snapshot is still REFUSED, and writes nothing", async () => {
    synthDevice();
    DB.rowsFor.treatment_setup_readings = [
      { ...STALE_ROW, group_key: "g1" },
      { ...STALE_ROW, group_key: "g2" },
    ];
    DB.rpcResult = {
      submission_id: "sub-should-not-happen",
      groups: 1,
      readings: 1,
      reused: false,
    };

    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-stale-revise",
      expectedGroupKeys: ["g1"],
      groups: [
        {
          groupKey: "g1",
          newGroupRef: null,
          channels: [1],
          readings: [READING(120)],
        },
      ],
    });

    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error).toBe(SETUP_GROUPS_MOVED);
    // REFUSED BEFORE THE WRITE. A refusal that still called the command would
    // be a message, not a guard.
    expect(
      DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity"),
      "the command ran anyway",
    ).toHaveLength(0);
  });

  // CODEX #1205 4400032918. A save that REVISES g1 and ADDS a group commits
  // both; its answer is lost; the retry carries the original expectedGroupKeys
  // (["g1"]) while the database now also holds the group the attempt allocated.
  const REVISE_AND_ADD = {
    ...ROUTE,
    blockId: "block-1",
    machineId: "dev-1",
    modeKey: "galvanic",
    idempotencyKey: "save-key-committed-retry",
    expectedGroupKeys: ["g1"],
    groups: [
      { groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] },
      { groupKey: null, newGroupRef: "g2", channels: [2], readings: [READING(130)] },
    ],
  };

  it("a COMMITTED retry (revise + add, answer lost) reaches the command and is reused", async () => {
    synthDevice();
    DB.rowsFor.treatment_setup_readings = [
      { ...STALE_ROW, group_key: "g1" },
      { ...STALE_ROW, group_key: "g2" },
    ];
    DB.rowsFor.treatment_setup_submissions = [{ id: "sub-committed" }];
    DB.rpcResult = { submission_id: "sub-committed", groups: 2, readings: 2, reused: true };

    const out = await actions.recordSetupSubmissionAction(REVISE_AND_ADD);

    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    if (!out.ok) return;
    expect(out.reused).toBe(true);
    expect(
      DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity"),
      "the retry never reached the command that recognises the key",
    ).toHaveLength(1);
  });

  it("CONTROL: the same moved set with NO committed submission is still refused", async () => {
    // Without this the test above would also pass if the staleness check had
    // simply been removed.
    synthDevice();
    DB.rowsFor.treatment_setup_readings = [
      { ...STALE_ROW, group_key: "g1" },
      { ...STALE_ROW, group_key: "g2" },
    ];
    DB.rowsFor.treatment_setup_submissions = [];

    const out = await actions.recordSetupSubmissionAction(REVISE_AND_ADD);

    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error).toBe(SETUP_GROUPS_MOVED);
    expect(
      DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity"),
    ).toHaveLength(0);
  });

  it("a FAILED key lookup keeps the staleness check (not 'no submission', not 'committed')", async () => {
    synthDevice();
    DB.rowsFor.treatment_setup_readings = [
      { ...STALE_ROW, group_key: "g1" },
      { ...STALE_ROW, group_key: "g2" },
    ];
    DB.errorFor.treatment_setup_submissions = { message: "boom" };

    const out = await actions.recordSetupSubmissionAction(REVISE_AND_ADD);

    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error).toBe(SETUP_GROUPS_MOVED);
  });

  it("CONTROL: an UNCHANGED snapshot lets a revise through", async () => {
    // Without this the refusal above would also pass if every revise were
    // refused, which would block the ordinary case of correcting a setting.
    synthDevice();
    DB.rowsFor.treatment_setup_readings = [{ ...STALE_ROW, group_key: "g1" }];
    DB.rpcResult = {
      submission_id: "sub-revise",
      groups: 1,
      readings: 1,
      reused: false,
    };

    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-fresh-revise",
      expectedGroupKeys: ["g1"],
      groups: [
        {
          groupKey: "g1",
          newGroupRef: null,
          channels: [1],
          readings: [READING(120)],
        },
      ],
    });

    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(
      DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity"),
    ).toHaveLength(1);
  });
});

// THE UNIT THE IDENTITY WRITES BELOW ARE MADE AGAINST. The action now checks the pick against the studio's own inventory and
// the catalogue, so every case that expects a write needs a registered, supported unit and mode.
const UNIT_ID = "11111111-1111-4111-8111-111111111111";
const UNIT_MODE = "galvanic";
const unitRow = (over: Record<string, unknown> = {}) => ({
  id: UNIT_ID,
  studio_id: "studio-1",
  machine_profile_id: synthetic.SYNTHETIC_DEMO_PROFILE.profileId,
  machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version,
  display_name: "Room 9",
  installed_options: [],
  retired_at: null,
  ...over,
});
function arrangeUnit(over: Record<string, unknown> = {}) {
  vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", "1");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  DB.rowsFor.studio_machines = [unitRow(over)];
}
afterEach(() => vi.unstubAllEnvs());

const RECEIPT = (updatedAt: string) => ({
  updated_at: updatedAt,
  reused: false,
  machine_profile_id: "fixture:p",
  studio_machine_id: "11111111-1111-4111-8111-111111111111",
  machine_mode_key: "flash",
});

// ===========================================================================
// 0301 NOT APPLIED YET: saving the machine choice on an
// existing area says it cannot be saved yet. It never says saved.
// ===========================================================================
describe("recordBlockMachineIdentityAction without 0301", () => {
  const args = {
    clientId: "client-ana",
    sessionId: "session-1",
    blockId: "block-1",
    deviceId: UNIT_ID,
    modeKey: UNIT_MODE,
    profileId: null,
    idempotencyKey: "pick-key-0001",
  };
  beforeEach(() => arrangeUnit());

  it("a missing command (PGRST202) is a visible, definitive 'can't save the machine choice yet'", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcError = { code: "PGRST202", message: "Could not find the function" };
    const out = await actions.recordBlockMachineIdentityAction(args);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.code).toBe("rejected");
    expect(out.error).toMatch(/can't save the machine choice yet/i);
  });

  it("NEGATIVE CONTROL: another refusal keeps its own message, not the 0301 one", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcError = { code: "23514", message: "check violation" };
    const out = await actions.recordBlockMachineIdentityAction(args);
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).not.toMatch(/yet/i);
  });

  it("with the command present the choice is saved", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcResult = RECEIPT("v2");
    const out = await actions.recordBlockMachineIdentityAction(args);
    expect(out.ok).toBe(true);
  });
});

// ===========================================================================
// MULTIPLEX ON AN AREA THAT ALREADY HOLDS xCELL VALUES IS REFUSED BY THE SERVER (one xCell, one Mode control).
// The Mode control hides MultiPlex for such an area, but a stale tab or a crafted request must not reach the area's identity: the
// command refuses it inside its transaction and the action reports it as rejected, never saved.
// ===========================================================================
describe("recordBlockMachineIdentityAction refuses MultiPlex on a legacy-valued area (server side)", () => {
  const multiplex = {
    clientId: "client-ana", sessionId: "session-1", blockId: "block-legacy",
    deviceId: UNIT_ID, modeKey: "multiplex", profileId: null as string | null, idempotencyKey: "pick-key-0002",
  };
  beforeEach(() => arrangeUnit({ machine_profile_id: "dectro-apilus:xcell-pur", machine_profile_version: 1 }));

  it("the command's refusal is returned as rejected: no identity is reported as stored", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcError = { code: "P0001", message: "This area already holds xCell Pur readings; add a new area for another machine." };
    const out = await actions.recordBlockMachineIdentityAction(multiplex);
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.code).toBe("rejected");
    expect((out as { identity?: unknown }).identity).toBeUndefined();
    expect(DB.calls.some((c) => c.fn === "record_block_machine_identity")).toBe(true);
  });

  it("NEGATIVE CONTROL: the same request on an area with no legacy values is stored", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcResult = { ...RECEIPT("v3"), machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex" };
    expect((await actions.recordBlockMachineIdentityAction(multiplex)).ok).toBe(true);
  });
});

// ===========================================================================
// AN IMPOSSIBLE UNIT / MODE PAIR IS REFUSED BEFORE ANYTHING IS WRITTEN
// The identity command only checks that the unit is the studio's and not retired. The action applies the contract
// `rememberMachineSelectionAction` uses, first, so a stale panel or a crafted request cannot store a mode the unit's model does
// not offer. Every refusal here must leave the command uncalled: "nothing written" is the point.
// ===========================================================================
describe("recordBlockMachineIdentityAction checks the choice against the unit's contract first", () => {
  const base = {
    clientId: "client-ana",
    sessionId: "session-1",
    blockId: "block-1",
    deviceId: UNIT_ID,
    modeKey: UNIT_MODE,
    profileId: null as string | null,
    idempotencyKey: "pick-key-0001",
  };
  const wrote = () => DB.calls.some((c) => c.fn === "record_block_machine_identity");
  beforeEach(() => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcResult = RECEIPT("v2");
  });

  it("CONTROL: a supported mode on a registered unit is saved, and the command is called once with it", async () => {
    arrangeUnit();
    const out = await actions.recordBlockMachineIdentityAction(base);
    expect(out.ok).toBe(true);
    expect(DB.calls.filter((c) => c.fn === "record_block_machine_identity")).toHaveLength(1);
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_mode_key: UNIT_MODE });
  });

  it("a mode the unit's model does not offer is refused with clear copy and NOTHING is written", async () => {
    arrangeUnit();
    const out = await actions.recordBlockMachineIdentityAction({ ...base, modeKey: "blend" });
    expect(out).toMatchObject({ ok: false, code: "rejected" });
    if (!out.ok) {
      expect(out.error).toMatch(/does not offer that mode/i);
      expect(out.error).toMatch(/nothing was saved/i);
    }
    expect(wrote()).toBe(false);
  });

  it("an invented mode key is refused, nothing written", async () => {
    arrangeUnit();
    expect((await actions.recordBlockMachineIdentityAction({ ...base, modeKey: "not-a-mode" })).ok).toBe(false);
    expect(wrote()).toBe(false);
  });

  // AVAILABILITY IS LEFT TO THE RECEIPT-AWARE COMMAND. The command answers a repeated key from its receipt
  // before it looks at the unit, and refuses a NEW write to a retired or foreign unit itself, so the action calls it and, when it
  // refuses, reports the preflight's own clear words.
  it("a unit that is not this studio's: the command is asked and refuses the NEW write; the clear words come back", async () => {
    arrangeUnit({ studio_id: "studio-other" });
    DB.rpcResult = null;
    DB.rpcError = { code: "23514", message: "That machine is not available in this studio." };
    const out = await actions.recordBlockMachineIdentityAction(base);
    expect(out).toMatchObject({ ok: false, code: "rejected" });
    expect(wrote()).toBe(true);
  });

  it("a retired unit: a NEW write is refused by the command and the words are 'out of service'", async () => {
    arrangeUnit({ retired_at: "2026-10-01T00:00:00Z" });
    DB.rpcResult = null;
    DB.rpcError = { code: "23514", message: "That machine is not available in this studio." };
    const out = await actions.recordBlockMachineIdentityAction(base);
    expect(out).toMatchObject({ ok: false, code: "rejected" });
    if (!out.ok) expect(out.error).toMatch(/out of service/i);
    expect(wrote()).toBe(true);
  });

  it("a unit registered against a superseded profile version is refused, nothing written", async () => {
    arrangeUnit({ machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version - 1 });
    expect((await actions.recordBlockMachineIdentityAction(base)).ok).toBe(false);
    expect(wrote()).toBe(false);
  });

  it("a profile id that is not the unit's own is refused, nothing written", async () => {
    arrangeUnit();
    const out = await actions.recordBlockMachineIdentityAction({ ...base, profileId: "some-other-profile" });
    expect(out).toMatchObject({ ok: false, code: "rejected" });
    expect(wrote()).toBe(false);
  });

  it("the unit's own profile id is accepted (NEGATIVE CONTROL for the mismatch case)", async () => {
    arrangeUnit();
    const out = await actions.recordBlockMachineIdentityAction({ ...base, profileId: synthetic.SYNTHETIC_DEMO_PROFILE.profileId });
    expect(out.ok).toBe(true);
    expect(wrote()).toBe(true);
  });

  it("the legacy model (no unit) carries no mode: a mode with it is refused, nothing written", async () => {
    arrangeUnit();
    const out = await actions.recordBlockMachineIdentityAction({
      ...base,
      deviceId: null,
      modeKey: "thermo",
      profileId: "dectro-apilus:xcell",
    });
    expect(out.ok).toBe(false);
    expect(wrote()).toBe(false);
  });

  it("an unreadable inventory is UNKNOWN (the retry key is kept), nothing written and never 'saved'", async () => {
    arrangeUnit();
    DB.errorFor.studio_machines = { message: "boom" };
    const out = await actions.recordBlockMachineIdentityAction(base);
    expect(out).toMatchObject({ ok: false, code: "unknown" });
    expect(wrote()).toBe(false);
  });

  // ---- THE LOST-ANSWER RETRY: commit, lose the reply, the unit is retired, retry the SAME key, recover.
  describe("a same-key retry of a committed write recovers whatever has changed since", () => {
    const STORED_ROW = [{ id: "block-1", machine_profile_id: null, studio_machine_id: UNIT_ID, machine_mode_key: UNIT_MODE }];
    const REPLAY = { ...RECEIPT("v2"), reused: true, machine_mode_key: UNIT_MODE };

    it("the full story: the write commits and its reply is lost, the unit is then retired, the same key recovers the stored result", async () => {
      // 1. the original write: the reply is lost (transport failure): unknown, so the caller keeps its key.
      arrangeUnit();
      DB.rpcError = { message: "fetch failed" };
      const first = await actions.recordBlockMachineIdentityAction(base);
      expect(first).toMatchObject({ ok: false, code: "unknown" });
      // 2. it had committed; the unit is retired afterwards.
      DB.calls = [];
      DB.rpcError = null;
      DB.rpcResult = REPLAY;
      arrangeUnit({ retired_at: "2026-11-07T00:00:00Z" });
      // 3. the SAME key: the command answers from its receipt.
      const retry = await actions.recordBlockMachineIdentityAction(base);
      expect(retry).toMatchObject({ ok: true, reused: true, updatedAt: "v2" });
      expect(DB.calls.filter((c) => c.fn === "record_block_machine_identity")).toHaveLength(1);
      expect(DB.calls.at(-1)?.args).toMatchObject({ p_idempotency_key: "pick-key-0001" });
    });

    it("the inventory read fails at retry time and the block already stores this choice: the key still recovers", async () => {
      arrangeUnit();
      DB.errorFor.studio_machines = { message: "boom" };
      DB.rowsFor.session_blocks = STORED_ROW;
      DB.rpcResult = REPLAY;
      const out = await actions.recordBlockMachineIdentityAction(base);
      expect(out).toMatchObject({ ok: true, reused: true });
    });

    it("the mode is no longer offered but the block already stores this choice: the replay is still answered", async () => {
      arrangeUnit({ machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version - 1 });
      DB.rowsFor.session_blocks = STORED_ROW;
      DB.rpcResult = REPLAY;
      expect((await actions.recordBlockMachineIdentityAction(base)).ok).toBe(true);
    });

    it("NEGATIVE CONTROL: the same impossible choice with NOTHING stored is still refused before the command", async () => {
      arrangeUnit({ machine_profile_version: synthetic.SYNTHETIC_DEMO_PROFILE.version - 1 });
      DB.rowsFor.session_blocks = [{ id: "block-1", machine_profile_id: null, studio_machine_id: null, machine_mode_key: null }];
      expect((await actions.recordBlockMachineIdentityAction(base)).ok).toBe(false);
      expect(wrote()).toBe(false);
    });

  });
});

// ===========================================================================
// THE FORM'S OWN IDENTITY WRITE IS NOT "CHANGED ELSEWHERE"
// The held version is checked INSIDE the command's transaction and the new one comes back from
// the same UPDATE ... RETURNING, so the action reads nothing itself.
// ===========================================================================
describe("recordBlockMachineIdentityAction hands back the new block version", () => {
  const args = {
    clientId: "client-ana",
    sessionId: "session-1",
    blockId: "block-1",
    deviceId: UNIT_ID,
    modeKey: UNIT_MODE,
    profileId: null,
    idempotencyKey: "pick-key-0001",
  };
  beforeEach(() => arrangeUnit());
  it("passes the held version to the command and returns the version the command returned", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcResult = RECEIPT("v2");
    const out = await actions.recordBlockMachineIdentityAction({ ...args, expectedUpdatedAt: "v1" });
    expect(out).toMatchObject({ ok: true, updatedAt: "v2", reused: false });
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_expected_updated_at: "v1", p_idempotency_key: "pick-key-0001" });
  });
  it("without a held version it sends null; a reply that is not the receipt object is UNKNOWN, never 'saved'", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcResult = RECEIPT("v2");
    expect((await actions.recordBlockMachineIdentityAction(args)).ok).toBe(true);
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_expected_updated_at: null });
    DB.rpcResult = null;
    const odd = await actions.recordBlockMachineIdentityAction(args);
    expect(odd).toMatchObject({ ok: false, code: "unknown" });
  });
  it("NEGATIVE CONTROL: a stale_block_version refusal from the command is the changed-elsewhere conflict, with no token", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcError = { code: "P0001", message: "stale_block_version: this settings block was changed elsewhere" };
    const out = await actions.recordBlockMachineIdentityAction({ ...args, expectedUpdatedAt: "v1" });
    expect(out.ok).toBe(false);
    expect((out as { error?: string }).error).toMatch(/changed elsewhere/);
    expect("updatedAt" in out).toBe(false);
  });
  it("a refused write returns no token", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcError = { code: "23514", message: "check violation" };
    const out = await actions.recordBlockMachineIdentityAction({ ...args, expectedUpdatedAt: "v1" });
    expect(out.ok).toBe(false);
    expect("updatedAt" in out).toBe(false);
  });
  // A stored pick must reach the session page data, like Save, so a reopened editor is never stale.
  it("a stored identity write revalidates the session page, and a refused or failed one does not", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    revalidatePathMock.mockClear();
    DB.rpcResult = RECEIPT("v2");
    expect((await actions.recordBlockMachineIdentityAction({ ...args, expectedUpdatedAt: "v1" })).ok).toBe(true);
    expect(revalidatePathMock).toHaveBeenCalledTimes(1);
    expect(revalidatePathMock).toHaveBeenCalledWith("/clients/client-ana/sessions/session-1");

    revalidatePathMock.mockClear();
    DB.rpcError = { code: "P0001", message: "stale_block_version: this settings block was changed elsewhere" };
    expect((await actions.recordBlockMachineIdentityAction({ ...args, expectedUpdatedAt: "v1" })).ok).toBe(false);
    DB.rpcError = { code: "23514", message: "check violation" };
    expect((await actions.recordBlockMachineIdentityAction({ ...args, expectedUpdatedAt: "v1" })).ok).toBe(false);
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
  it("the action reads session_blocks itself no more (no before/after race)", () => {
    const src = readFileSync("app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts", "utf8");
    expect(src).not.toMatch(/readBlockVersion|block-version/);
  });
});

// ===========================================================================
// A LOST ANSWER IS UNKNOWN, AND A SAME-KEY REPLAY IS ANSWERED FROM ITS RECEIPT
// ===========================================================================
describe("recordBlockMachineIdentityAction: a lost answer is unknown, a replay returns the stored version and identity", () => {
  const args = {
    clientId: "client-ana",
    sessionId: "session-1",
    blockId: "block-1",
    deviceId: UNIT_ID,
    modeKey: UNIT_MODE,
    profileId: null,
    idempotencyKey: "pick-key-0001",
    expectedUpdatedAt: "v1",
  };
  beforeEach(() => arrangeUnit());
  it("a transport failure (no database code) is code 'unknown', not 'not_persisted' or a refusal, so the caller keeps the key", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcError = { message: "fetch failed" };
    const out = await actions.recordBlockMachineIdentityAction(args);
    expect(out).toMatchObject({ ok: false, code: "unknown" });
  });
  it("a definitive refusal stays 'rejected' (nothing was written, the key is released)", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcError = { code: "23514", message: "check violation" };
    expect(await actions.recordBlockMachineIdentityAction(args)).toMatchObject({ ok: false, code: "rejected" });
  });
  it("a replay returns the STORED version and identity with reused: true", async () => {
    signIn("studio-1", "prac-1", "practitioner");
    DB.rpcResult = { ...RECEIPT("v2"), reused: true };
    const out = await actions.recordBlockMachineIdentityAction(args);
    expect(out).toEqual({
      ok: true,
      reused: true,
      updatedAt: "v2",
      identity: { profileId: "fixture:p", deviceId: "11111111-1111-4111-8111-111111111111", modeKey: "flash" },
    });
  });
});

// A non-replayed submission stamps the block identity (bumps updated_at) too.
describe("recordSetupSubmissionAction hands back the new block version", () => {
  const call = (expectedUpdatedAt?: string) =>
    actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0001",
      groups: [{ groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] }],
      ...(expectedUpdatedAt ? { expectedUpdatedAt } : {}),
    });
  const ok = (extra: Record<string, unknown> = {}) => {
    synthDevice();
    DB.rpcResult = { submission_id: "sub-1", groups: 1, readings: 1, reused: false, ...extra };
  };
  it("sends the held version and returns the version the command returned", async () => {
    ok({ block_updated_at: "v2" });
    const out = await call("v1");
    expect(out.ok).toBe(true);
    expect((out as { updatedAt?: string }).updatedAt).toBe("v2");
    expect(DB.calls.at(-1)?.args).toMatchObject({ p_expected_updated_at: "v1" });
  });
  // Cancel then reopen after "Save these settings" must not hold the pre-submission version.
  it("a successful submission revalidates the session page (replay included); a refused one does not", async () => {
    revalidatePathMock.mockClear();
    ok({ block_updated_at: "v2" });
    expect((await call("v1")).ok).toBe(true);
    expect(revalidatePathMock).toHaveBeenCalledTimes(1);
    expect(revalidatePathMock).toHaveBeenCalledWith("/clients/client-ana/sessions/session-1");
    revalidatePathMock.mockClear();
    synthDevice();
    DB.rpcError = { code: "P0001", message: "stale_block_version: this settings block was changed elsewhere" };
    expect((await call("v1")).ok).toBe(false);
    expect(revalidatePathMock).not.toHaveBeenCalled();
  });
  it("without a held version no token is expected back", async () => {
    ok();
    const out = await call();
    expect(out.ok).toBe(true);
    expect("updatedAt" in out).toBe(false);
  });
  it("NEGATIVE CONTROL: a stale_block_version refusal rolls the save back and reads as changed-elsewhere", async () => {
    synthDevice();
    DB.rpcError = { code: "P0001", message: "stale_block_version: this settings block was changed elsewhere" };
    const out = await call("v1");
    expect(out.ok).toBe(false);
    expect((out as { code?: string }).code).toBe("rejected");
    expect((out as { error?: string }).error).toMatch(/changed elsewhere/);
  });
});

// A same-key replay hands back NO token (the command returns none when reused).
describe("a replayed submission hands back no token", () => {
  it("NEGATIVE CONTROL: reused=true carries no block_updated_at, so no token and the next block save still conflicts", async () => {
    synthDevice();
    DB.rpcResult = { submission_id: "sub-1", groups: 1, readings: 1, reused: true };
    const out = await actions.recordSetupSubmissionAction({
      ...ROUTE,
      blockId: "block-1",
      machineId: "dev-1",
      modeKey: "galvanic",
      idempotencyKey: "save-key-0001",
      groups: [{ groupKey: "g1", newGroupRef: null, channels: [1], readings: [READING(120)] }],
      expectedUpdatedAt: "v1",
    });
    expect(out.ok).toBe(true);
    expect("updatedAt" in out).toBe(false);
  });
});

// 0301 receipts: every caller of the identity write outside the tests. The write needs a per-pick retry key and
// a caller that settles an unconfirmed answer by it, so only the panel's wrapper may call the action, and only the action the query.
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

// PLATFORM ROLLOUT at the context level: the loader is where a failed read must refuse, an existing block must keep its
// route, and a studio with no legacy history must make no rollout read at all.
describe("loadMachineSetupContext and the platform rollout", () => {
  const NEW_SETUP = { clientId: "client-ana", sessionId: "session-1" };
  const EXISTING = { clientId: "client-ana", sessionId: "session-1", blockId: "block-1" };
  const existingPurBlock = () => {
    DB.rowsFor.session_blocks = [{ studio_machine_id: "unit-pur" }];
    DB.rowsFor.studio_machines = [{ id: "unit-pur" }];
  };

  const PUR_UNIT_ID = "22222222-2222-4222-8222-222222222222";
  const purRow = (over: Record<string, unknown> = {}) => ({
    id: PUR_UNIT_ID, studio_id: "studio-fett", machine_profile_id: "dectro-apilus:xcell-pur",
    machine_profile_version: 1, display_name: "Dectro xCell", installed_options: [], retired_at: null, ...over,
  });

  it("THE SWITCH OFF applies to a NEW area (history alone no longer offers the xCell choice; MultiPlex stays offered with the placeholder) and an EXISTING area keeps its offer", async () => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = true; ROLLOUT.value = "on";
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    DB.rowsFor.studio_machines = [purRow()];
    SWITCH.value = { available: true, enabled: true };
    const on = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(on.legacyMachine).not.toBeNull();
    expect(on.multiplexRoute).not.toBeNull();
    SWITCH.value = { available: true, enabled: false };
    const off = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(off.legacyMachine, "xCell switched off: a new area is not offered the existing xCell choice").toBeNull();
    expect(off.multiplexRoute, "MultiPlex is still offered, with the placeholder rather than the registered unit").toMatchObject({ unspecified: true });
    expect(on.multiplexRoute?.unspecified, "switch on with a live unit binds the registered unit").toBe(false);
    const existing = await actions.loadMachineSetupContext(EXISTING);
    expect(existing.legacyMachine, "an existing area keeps what it was charted with").not.toBeNull();
    SWITCH.value = { available: false };
    const unavailable = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(unavailable.legacyMachine, "an unavailable switch changes nothing").not.toBeNull();
  });

  it("THE SWITCH OFF also withholds the LIVE xCell Pur UNIT from a NEW area's picker (it must not appear as an ordinary native machine), and an existing area keeps its unit", async () => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = true; ROLLOUT.value = "on";
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    DB.rowsFor.studio_machines = [purRow()];
    SWITCH.value = { available: true, enabled: true };
    expect((await actions.loadMachineSetupContext(NEW_SETUP)).devices.map((d) => d.deviceId)).toContain(PUR_UNIT_ID);
    SWITCH.value = { available: true, enabled: false };
    const off = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(off.legacyMachine).toBeNull();
    expect(off.devices.map((d) => d.deviceId)).not.toContain(PUR_UNIT_ID);
    const existing = await actions.loadMachineSetupContext(EXISTING);
    expect(existing.devices.map((d) => d.deviceId)).toContain(PUR_UNIT_ID);
  });

  it("with ONLY a RETIRED xCell unit, or none, MultiPlex still routes to the placeholder (no refusal; nothing is created by a save)", async () => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = true; ROLLOUT.value = "on";
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    SWITCH.value = { available: true, enabled: true };
    DB.filterRetired = true;
    DB.rowsFor.studio_machines = [purRow({ retired_at: "2026-11-01T00:00:00Z" })];
    expect((await actions.loadMachineSetupContext(NEW_SETUP)).multiplexRoute?.unspecified).toBe(true);
    DB.rowsFor.studio_machines = [];
    expect((await actions.loadMachineSetupContext(NEW_SETUP)).multiplexRoute?.unspecified).toBe(true);
  });

  it("THE STUDIO DEFAULT is the new area's lowest-priority preselect, and an EXISTING area has none", async () => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = true; ROLLOUT.value = "on";
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    DB.rowsFor.studio_machines = [purRow()];
    SWITCH.value = { available: true, enabled: true };
    expect((await actions.loadMachineSetupContext(NEW_SETUP)).defaultMachine).toEqual({ kind: "legacy" });
    expect((await actions.loadMachineSetupContext(EXISTING)).defaultMachine).toBeNull();
    SWITCH.value = { available: false };
    expect((await actions.loadMachineSetupContext(NEW_SETUP)).defaultMachine, "no switches: the only machine the studio has").toEqual({ kind: "legacy" });
  });

  describe("a new area starts only on a machine the studio is known to have", () => {
    const SENIOR_ID = "33333333-3333-4333-8333-333333333333";
    const seniorRow = (over: Record<string, unknown> = {}) => purRow({
      id: SENIOR_ID, machine_profile_id: "dectro-apilus:senior-3g", display_name: "Apilus Senior 3G",
      machine_profile_version: MACHINE_CATALOGUE.find((p) => p.profileId === "dectro-apilus:senior-3g" && p.availability === "active")!.version,
      ...over,
    });
    const arrange = (rows: unknown[]) => {
      signIn("studio-fett", "pract-owner-a");
      HISTORY.value = true;
      SWITCH.value = { available: true, enabled: true };
      DB.rowsFor.machine_profile_mode_contract = MACHINE_CATALOGUE.flatMap((p) => p.modes.map((m) => ({ mode_key: m.key, machine_profile_version: p.version })));
      DB.rowsFor.studio_machines = rows;
      DB.rowsFor.practitioners = [{ default_machine_id: null, default_machine_mode: null }];
    };
    const SENIOR = { kind: "native", deviceId: SENIOR_ID };

    it("a Senior-only studio with the seeded xCell default starts on its Senior, even for a client whose older area stored no machine", async () => {
      arrange([seniorRow()]);
      CLIENT_LAST.value = { profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null };
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ctx.legacyMachine, "xCell stays in the list").not.toBeNull();
      expect([ctx.clientLastMachine, ctx.defaultMachine, ctx.manualMachineOnly]).toEqual([null, SENIOR, false]);
    });
    it("an xCell that was never registered, beside a registered Senior, starts new areas as it does today", async () => {
      arrange([seniorRow()]);
      XCELL.value = "used";
      CLIENT_LAST.value = { profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null };
      expect((await actions.loadMachineSetupContext(NEW_SETUP)).clientLastMachine).toEqual({ deviceId: null, modeKey: null, legacy: true });
      CLIENT_LAST.value = null;
      const fresh = await actions.loadMachineSetupContext(NEW_SETUP);
      expect([fresh.defaultMachine, fresh.manualMachineOnly]).toEqual([{ kind: "legacy" }, false]);
      SWITCH.value = { available: true, enabled: true, seniorDefault: true };
      expect((await actions.loadMachineSetupContext(NEW_SETUP)).defaultMachine, "the owner's Senior default stays").toEqual(SENIOR);
    });
    it("with its Senior switched off the xCell that is on starts; with a Senior on an older contract version the practitioner chooses", async () => {
      arrange([seniorRow()]);
      SWITCH.value = { available: true, enabled: true, seniorOff: true };
      expect((await actions.loadMachineSetupContext(NEW_SETUP)).defaultMachine).toEqual({ kind: "legacy" });
      for (const switches of [{ available: true, enabled: true }, { available: false }] as const) {
        arrange([seniorRow({ machine_profile_version: 1 })]);
        SWITCH.value = switches;
        const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
        expect(ctx.legacyMachine, "xCell stays in the list").not.toBeNull();
        expect([ctx.clientLastMachine, ctx.defaultMachine, ctx.manualMachineOnly]).toEqual([null, null, false]);
      }
    });
    it("the xCell rollout could not be read in a studio that owns an xCell: a valid Senior default still applies", async () => {
      arrange([purRow(), seniorRow()]);
      ROLLOUT.value = "error";
      SWITCH.value = { available: true, enabled: true, seniorDefault: true };
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ctx.legacyMachine, "xCell cannot be offered just now").toBeNull();
      expect([ctx.defaultMachine, ctx.manualMachineOnly]).toEqual([SENIOR, false]);
      SWITCH.value = { available: true, enabled: true };
      const xcellDefault = await actions.loadMachineSetupContext(NEW_SETUP);
      expect([xcellDefault.defaultMachine, xcellDefault.manualMachineOnly], "with the xCell default, nothing is chosen in its place").toEqual([null, true]);
    });
    it("no registered unit: new areas start on xCell Pur, for a new studio, one with xCell areas and one whose older areas stored only a mode", async () => {
      for (const [standing, last] of [["none", null], ["used", null], ["none", { profileId: "dectro-apilus:xcell", deviceId: null, modeKey: null }]] as const) {
        arrange([]);
        XCELL.value = standing;
        CLIENT_LAST.value = last;
        const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
        expect(ctx.defaultMachine, standing).toEqual({ kind: "legacy" });
        expect(ctx.clientLastMachine).toEqual(last ? { deviceId: null, modeKey: null, legacy: true } : null);
      }
      CLIENT_LAST.value = null;
      for (const standing of ["removed", "unknown"] as const) {
        XCELL.value = standing;
        expect((await actions.loadMachineSetupContext(NEW_SETUP)).defaultMachine, `its own machines were retired, or that could not be read: ${standing}`).toBeNull();
      }
    });
    it("asks for the studio's own xCell history only beside another registered machine", async () => {
      arrange([seniorRow()]);
      await actions.loadMachineSetupContext(NEW_SETUP);
      arrange([]);
      await actions.loadMachineSetupContext(NEW_SETUP);
      expect(XCELL.beside).toEqual([true, false]);
    });
    it("a registered Pur needs no further read, and an existing area makes none", async () => {
      arrange([purRow()]);
      await actions.loadMachineSetupContext(NEW_SETUP);
      arrange([]);
      await actions.loadMachineSetupContext(EXISTING);
      expect([XCELL.reads, XCELL.mostlyReads]).toEqual([0, 0]);
    });
    it("a registered Pur beside a Senior: the studio's latest areas decide, and only a new area with the xCell default asks for them", async () => {
      arrange([purRow(), seniorRow()]);
      for (const [mostly, machine] of [[false, null], [true, { kind: "legacy" }]] as const) {
        XCELL.mostly = mostly;
        const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
        expect([ctx.defaultMachine, ctx.manualMachineOnly]).toEqual([machine, false]);
      }
      expect(XCELL.mostlyReads).toBe(2);
      SWITCH.value = { available: true, enabled: true, seniorDefault: true };
      expect((await actions.loadMachineSetupContext(NEW_SETUP)).defaultMachine).toEqual(SENIOR);
      SWITCH.value = { available: true, enabled: true, seniorOff: true };
      XCELL.mostly = false;
      expect((await actions.loadMachineSetupContext(NEW_SETUP)).defaultMachine, "the Senior is switched off").toEqual({ kind: "legacy" });
      await actions.loadMachineSetupContext(EXISTING);
      expect(XCELL.mostlyReads).toBe(2);
    });
    it("settings that could not be read: a remembered Senior stays listed but nothing is chosen; an existing area is unaffected", async () => {
      arrange([seniorRow()]);
      DB.rowsFor.practitioners = [{ default_machine_id: SENIOR_ID, default_machine_mode: null }];
      expect((await actions.loadMachineSetupContext(NEW_SETUP)).remembered?.deviceId, "control").toBe(SENIOR_ID);
      SWITCH.value = { failed: true };
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ctx.devices.map((d) => d.deviceId)).toContain(SENIOR_ID);
      expect([ctx.remembered, ctx.clientLastMachine, ctx.defaultMachine, ctx.manualMachineOnly]).toEqual([null, null, null, true]);
      const existing = await actions.loadMachineSetupContext(EXISTING);
      expect([existing.remembered?.deviceId, existing.manualMachineOnly]).toEqual([SENIOR_ID, false]);
    });
    it("the studio's units could not be read: nothing is chosen, not even an xCell it has charted on", async () => {
      arrange([]);
      XCELL.value = "used";
      DB.errorFor.studio_machines = { message: "timeout" };
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect([ctx.defaultMachine, ctx.manualMachineOnly]).toEqual([null, true]);
    });
  });

  it("a FAILED rollout read for a studio with legacy history gives no route, withholds the legacy offer and returns the retryable message", async () => {
    signIn("studio-one", "pract-a");
    HISTORY.value = true; ROLLOUT.value = "error";
    const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(ROLLOUT.reads).toBe(1);
    expect(ctx.multiplexRoute).toBeNull();
    expect(ctx.legacyMachine).toBeNull();
    expect(ctx.inventoryReason).toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
    expect(ctx.rolloutNotice).toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
  });

  it("OFF keeps an EXISTING xCell Pur block's route: the rollout is not even read and the offer stays", async () => {
    signIn("studio-one", "pract-a");
    HISTORY.value = true; ROLLOUT.value = "off"; existingPurBlock();
    const ctx = await actions.loadMachineSetupContext(EXISTING);
    expect(ROLLOUT.reads).toBe(0);
    expect(ctx.legacyMachine).not.toBeNull();
    expect(ctx.inventoryReason).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
  });

  it("an ERROR keeps an EXISTING xCell Pur block's route: nothing is refused or withheld", async () => {
    signIn("studio-one", "pract-a");
    HISTORY.value = true; ROLLOUT.value = "error"; existingPurBlock();
    const ctx = await actions.loadMachineSetupContext(EXISTING);
    expect(ROLLOUT.reads).toBe(0);
    expect(ctx.legacyMachine).not.toBeNull();
    expect(ctx.inventoryReason).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
  });

  it("OFF for a NEW setup hides the MultiPlex route (and reads the rollout once)", async () => {
    signIn("studio-one", "pract-a");
    HISTORY.value = true; ROLLOUT.value = "off";
    const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(ROLLOUT.reads).toBe(1);
    expect(ctx.multiplexRoute).toBeNull();
    expect(ctx.inventoryReason).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
  });

  it("a registered unit is the route's unit only with the rollout On; with it Off or errored the route is the placeholder, never the registered unit", async () => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = true;
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    DB.rowsFor.studio_machines = [{
      id: "22222222-2222-4222-8222-222222222222", studio_id: "studio-fett", machine_profile_id: "dectro-apilus:xcell-pur",
      machine_profile_version: 1, display_name: "Dectro xCell", installed_options: [], retired_at: null,
    }];
    ROLLOUT.value = "on";
    const on = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(on.multiplexRoute).toEqual({ deviceId: "22222222-2222-4222-8222-222222222222", modeKey: "multiplex", unspecified: false });
    for (const v of ["off", "error"] as const) {
      ROLLOUT.value = v;
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      // MultiPlex does not depend on the rollout, so it is still offered; but the registered unit is not the machine, the placeholder is.
      expect(ctx.multiplexRoute, v).toEqual({ deviceId: "unspecified:xcell-pur", modeKey: "multiplex", unspecified: true });
      expect(ctx.multiplexRoute?.deviceId, v).not.toBe("22222222-2222-4222-8222-222222222222");
    }
  });

  it("a FAILED rollout read withholds a registered xCell unit from the choices altogether, not only the legacy offer (it must not appear as a standalone machine)", async () => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = true;
    const PUR_UNIT = "22222222-2222-4222-8222-222222222222";
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    DB.rowsFor.studio_machines = [{
      id: PUR_UNIT, studio_id: "studio-fett", machine_profile_id: "dectro-apilus:xcell-pur",
      machine_profile_version: 1, display_name: "Dectro xCell", installed_options: [], retired_at: null,
    }];
    ROLLOUT.value = "on";
    const on = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(on.devices.map((d) => d.deviceId)).toContain(PUR_UNIT);
    ROLLOUT.value = "error";
    const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(ctx.legacyMachine).toBeNull();
    expect(ctx.devices.map((d) => d.deviceId)).not.toContain(PUR_UNIT);
    expect(ctx.remembered?.deviceId).not.toBe(PUR_UNIT);
    expect(ctx.suggestedMachine?.deviceId).not.toBe(PUR_UNIT);
    expect(ctx.clientLastMachine?.deviceId).not.toBe(PUR_UNIT);
    expect(ctx.inventoryReason).toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
    // OFF for a NEW setup also removes the unit (a retryable message is not needed: the rollout is known to be off).
    ROLLOUT.value = "off";
    const off = await actions.loadMachineSetupContext(NEW_SETUP);
    expect(off.devices.map((d) => d.deviceId)).not.toContain(PUR_UNIT);
    expect(off.rolloutNotice).toBeNull();
  });

  it("WIRING: a remembered selection of the xCell unit is returned with the rollout On and withheld (null) when the read failed", async () => {
    signIn("studio-fett", "pract-owner-a");
    HISTORY.value = true;
    const PUR_UNIT = "22222222-2222-4222-8222-222222222222";
    DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
    DB.rowsFor.studio_machines = [{
      id: PUR_UNIT, studio_id: "studio-fett", machine_profile_id: "dectro-apilus:xcell-pur",
      machine_profile_version: 1, display_name: "Dectro xCell", installed_options: [], retired_at: null,
    }];
    DB.rowsFor.practitioners = [{ default_machine_id: PUR_UNIT, default_machine_mode: "multiplex" }];
    ROLLOUT.value = "on";
    expect((await actions.loadMachineSetupContext(NEW_SETUP)).remembered?.deviceId).toBe(PUR_UNIT);
    ROLLOUT.value = "error";
    expect((await actions.loadMachineSetupContext(NEW_SETUP)).remembered).toBeNull();
  });

  // EVERY selection is pinned at the LOADER level. They cannot all be non-null in one call (the prior-unit suggestion is offered only when
  // nothing is remembered; a restored selection needs an existing block that does not itself use the unit), so three calls each arrange the
  // selections that can coexist, and each asserts "returned with the rollout On, null with the read failed".
  describe("every selection pointing at the xCell unit is withheld at the loader when the rollout read fails", () => {
    const PUR_UNIT = "22222222-2222-4222-8222-222222222222";
    const PUR_PROFILE = "dectro-apilus:xcell-pur";
    const arrange = () => {
      signIn("studio-fett", "pract-owner-a");
      HISTORY.value = true;
      DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
      DB.rowsFor.studio_machines = [{
        id: PUR_UNIT, studio_id: "studio-fett", machine_profile_id: PUR_PROFILE,
        machine_profile_version: 1, display_name: "Dectro xCell", installed_options: [], retired_at: null,
      }];
    };
    const reading = {
      session_block_id: "block-1", machine_profile_id: PUR_PROFILE, machine_profile_version: 1, mode_key: "multiplex", group_key: "g1",
      channels: [], stage_key: null, field_key: "slow_duration", value_numeric: 2, absence_reason: null, native_unit: "s", decimals: 0,
      revision: 1, capture_id: "cap-1", studio_machine_id: PUR_UNIT, observation_source: "practitioner-entered", recorded_at: "2026-10-01T10:00:00Z",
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
      arrange();
      DB.rowsFor.practitioners = [{ default_machine_id: PUR_UNIT, default_machine_mode: "multiplex" }];
      CLIENT_LAST.value = { profileId: PUR_PROFILE, deviceId: PUR_UNIT, modeKey: "multiplex" };
      const { on, failed, off } = await both(NEW_SETUP);
      expect(on.remembered?.deviceId).toBe(PUR_UNIT);
      expect(on.clientLastMachine?.deviceId).toBe(PUR_UNIT);
      expect(failed.remembered).toBeNull();
      expect(failed.clientLastMachine).toBeNull();
      // OFF: a NEW area does not start on the unit (the rollout was turned off after a pilot practitioner charted it), though the unit is still listed.
      expect(off.remembered).toBeNull();
      expect(off.clientLastMachine).toBeNull();
      expect(off.devices.map((d) => d.deviceId)).not.toContain(PUR_UNIT);
    });

    it("the suggested machine (nothing remembered; the client's last recorded setup used the unit)", async () => {
      arrange();
      DB.rowsFor.practitioners = [{ default_machine_id: null, default_machine_mode: null }];
      DB.rpcResult = [reading];
      const { on, failed, off } = await both(NEW_SETUP);
      expect(on.suggestedMachine?.deviceId).toBe(PUR_UNIT);
      expect(failed.suggestedMachine).toBeNull();
      expect(off.suggestedMachine).toBeNull();
    });

    it("the restored selection (an existing block whose recorded readings used the unit)", async () => {
      arrange();
      DB.rowsFor.practitioners = [{ default_machine_id: null, default_machine_mode: null }];
      DB.rowsFor.session_blocks = [{ studio_machine_id: null }];
      DB.rowsFor.treatment_setup_readings = [reading];
      const { on, failed, off } = await both(EXISTING);
      expect(on.restoredSelection?.deviceId).toBe(PUR_UNIT);
      expect(failed.restoredSelection).toBeNull();
      expect(off.restoredSelection?.deviceId).toBe(PUR_UNIT); // an existing block keeps its own record when Off
    });
  });

  describe("a studio that registered an xCell unit but has NO legacy xCell history", () => {
    const PUR_UNIT = "22222222-2222-4222-8222-222222222222";
    const arrange = () => {
      signIn("studio-fett", "pract-owner-a");
      HISTORY.value = false;
      DB.rowsFor.machine_profile_mode_contract = [{ mode_key: "multiplex", machine_profile_version: 1 }];
      DB.rowsFor.studio_machines = [{
        id: PUR_UNIT, studio_id: "studio-fett", machine_profile_id: "dectro-apilus:xcell-pur",
        machine_profile_version: 1, display_name: "Dectro xCell", installed_options: [], retired_at: null,
      }];
      DB.rowsFor.practitioners = [{ default_machine_id: PUR_UNIT, default_machine_mode: "multiplex" }];
    };
    it("reads the rollout; with it OFF a NEW setup cannot start on the unit (listed no more, not preselected)", async () => {
      arrange();
      ROLLOUT.value = "on";
      const on = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ROLLOUT.reads).toBe(1);
      expect(on.devices.map((d) => d.deviceId)).toContain(PUR_UNIT);
      expect(on.remembered?.deviceId).toBe(PUR_UNIT);
      expect(on.multiplexRoute, "a studio without the xCell choice gets MultiPlex on the placeholder, never on its registered unit").toMatchObject({ unspecified: true });
      ROLLOUT.value = "off";
      const off = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(off.devices.map((d) => d.deviceId)).not.toContain(PUR_UNIT);
      expect(off.remembered).toBeNull();
    });
    it("a failed read withholds the unit with the retryable message", async () => {
      arrange();
      ROLLOUT.value = "error";
      const ctx = await actions.loadMachineSetupContext(NEW_SETUP);
      expect(ctx.devices.map((d) => d.deviceId)).not.toContain(PUR_UNIT);
      expect(ctx.rolloutNotice).toBe(ROLLOUT_UNAVAILABLE_MESSAGE);
    });
    it("an EXISTING block already on the unit keeps it with the rollout OFF (no rollout read is needed)", async () => {
      arrange();
      existingPurBlock();
      ROLLOUT.value = "off";
      const before = ROLLOUT.reads;
      const ctx = await actions.loadMachineSetupContext(EXISTING);
      expect(ctx.devices.map((d) => d.deviceId)).toContain("unit-pur");
      expect(ROLLOUT.reads).toBe(before); // an existing block on the unit keeps its route without a read
    });
    it("a RETIRED unit and no history means no rollout read at all", async () => {
      arrange();
      DB.rowsFor.studio_machines = [{ ...(DB.rowsFor.studio_machines as Array<Record<string, unknown>>)[0], retired_at: "2026-10-01T00:00:00Z" }];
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

// ===========================================================================
// THE ROLLOUT, ASKED AGAIN AT WRITE TIME. A rollout read once when choices load is not enough, because a form opened while the unit was offered can submit after
// it was switched Off, and a crafted call can name the unit at any time, so every action that creates or assigns an xCell identity
// re-reads the rollout. Off and a failed read refuse before anything is sent; a block that already stores the unit is unaffected;
// a unit that is not the xCell makes no rollout read at all.
// ===========================================================================
describe("the rollout is re-read at write time by every path that assigns an xCell identity", async () => {
  const { XCELL_ROLLOUT_OFF_MESSAGE, ROLLOUT_UNAVAILABLE_MESSAGE_SAVE, XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN, ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN, XCELL_RECEIPT_UNKNOWN_MESSAGE } = await import("@/lib/machines/xcell-rollout-guard");
  const PUR = { machine_profile_id: "dectro-apilus:xcell-pur", machine_profile_version: 1 };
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
    vi.stubEnv("HONE_SYNTHETIC_MACHINE_PROFILE", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
    signIn("studio-1", "prac-1", "practitioner");
    DB.rowsFor.studio_machines = [unitRow(profile)];
    DB.rpcResult = RECEIPT("v2");
  };
  for (const p of PATHS) {
    describe(p.name, () => {
      it("Off: refused with the plain message, and no command is sent", async () => {
        arrange(PUR); ROLLOUT.value = "off";
        const out = await p.run(UNIT_ID, "multiplex");
        expect(out.ok).toBe(false);
        expect(out.error).toBe(p.rpc === "record_block_machine_identity" ? XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN : XCELL_ROLLOUT_OFF_MESSAGE);
        expect(DB.calls.filter((c) => c.fn === p.rpc)).toHaveLength(0);
      });
      it("a failed read: refused with the retryable message, and no command is sent", async () => {
        arrange(PUR); ROLLOUT.value = "error";
        const out = await p.run(UNIT_ID, "multiplex");
        expect(out.ok).toBe(false);
        if (p.rpc === "record_block_machine_identity") {
          expect(out.error).toBe(ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN);
          expect(out.error).toContain("reload the chart");
        } else {
          expect(out.error).toBe(ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
          expect(out.error).toContain("Nothing was saved.");
        }
        expect(DB.calls.filter((c) => c.fn === p.rpc)).toHaveLength(0);
      });
      it("On: reads the rollout once and is not refused by it", async () => {
        arrange(PUR); ROLLOUT.value = "on";
        const out = await p.run(UNIT_ID, "multiplex");
        expect(ROLLOUT.reads).toBe(1);
        expect(out.error).not.toBe(XCELL_ROLLOUT_OFF_MESSAGE);
        expect(out.error).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
      });
      it("EXISTING block already on this unit, with the rollout Off or failing: unaffected, and no rollout read", async () => {
        for (const v of ["off", "error"] as const) {
          arrange(PUR); ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
          DB.rowsFor.session_blocks = [{ studio_machine_id: UNIT_ID, machine_profile_id: "dectro-apilus:xcell-pur", machine_mode_key: "multiplex" }];
          const out = await p.run(UNIT_ID, "multiplex");
          expect(ROLLOUT.reads, v).toBe(0);
          expect(out.error, v).not.toBe(XCELL_ROLLOUT_OFF_MESSAGE);
          expect(out.error, v).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
        }
      });
      it("a unit that is NOT the xCell makes no rollout read, whatever the rollout says", async () => {
        for (const v of ["off", "error"] as const) {
          arrange({}); ROLLOUT.value = v; ROLLOUT.reads = 0;
          await p.run(UNIT_ID, UNIT_MODE);
          expect(ROLLOUT.reads, v).toBe(0);
        }
      });
    });
  }
  it("the identity command goes through when the rollout is On (a real write, not only 'not refused')", async () => {
    arrange(PUR); ROLLOUT.value = "on";
    const out = await actions.recordBlockMachineIdentityAction({ ...ROUTE_ARGS, deviceId: UNIT_ID, modeKey: "multiplex", profileId: null, idempotencyKey: "pick-key-0001" });
    expect(out.ok, out.ok ? "" : out.error).toBe(true);
    expect(DB.calls.filter((c) => c.fn === "record_block_machine_identity")).toHaveLength(1);
  });

  describe("a non-canonical retry key (tab, newline, Unicode space; leading or trailing) is refused up front", () => {
    const WHITESPACE = ["\t", "\n", "\r", "\u00a0", "\u2003", "\u3000", "\u200b", " "];
    const variantsOf = (key: string) => WHITESPACE.flatMap((w) => [w + key, key + w]);
    const { NON_CANONICAL_KEY_MESSAGE } = { NON_CANONICAL_KEY_MESSAGE: "This save could not be sent safely. Reload the chart and try again. Nothing was saved." };
    for (const v of ["off", "on"] as const) {
      it(`whole-setup submission (${v}): every variant of an EXISTING key, with its receipt present, sends nothing and reads no rollout`, async () => {
        for (const key of variantsOf("save-key-0001")) {
          arrange(PUR); ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
          DB.rowsFor.treatment_setup_submissions = [{ id: "sub-1" }];
          const out = await actions.recordSetupSubmissionAction({ ...ROUTE_ARGS, machineId: UNIT_ID, modeKey: "multiplex", idempotencyKey: key, groups: [GROUP] }) as { ok: boolean; error?: string };
          expect(out, JSON.stringify(key)).toMatchObject({ ok: false, error: NON_CANONICAL_KEY_MESSAGE });
          expect(DB.calls, JSON.stringify(key)).toHaveLength(0);
          expect(ROLLOUT.reads, JSON.stringify(key)).toBe(0);
        }
      });
      it(`identity command (${v}): every variant of an EXISTING key sends nothing and reads no rollout`, async () => {
        for (const key of variantsOf("pick-key-0001")) {
          arrange(PUR); ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
          const out = await actions.recordBlockMachineIdentityAction({ ...ROUTE_ARGS, deviceId: UNIT_ID, modeKey: "multiplex", profileId: null, idempotencyKey: key }) as { ok: boolean; error?: string };
          expect(out, JSON.stringify(key)).toMatchObject({ ok: false, error: NON_CANONICAL_KEY_MESSAGE });
          expect(DB.calls.filter((c) => c.fn === "record_block_machine_identity"), JSON.stringify(key)).toHaveLength(0);
          expect(ROLLOUT.reads, JSON.stringify(key)).toBe(0);
        }
      });
    }
    it("a genuine canonical same-key retry still replays while the rollout is Off, and a fresh key stays blocked", async () => {
      arrange(PUR); DB.rowsFor.session_blocks = [{ studio_machine_id: "22222222-2222-4222-8222-222222222222" }]; ROLLOUT.value = "off"; ROLLOUT.reads = 0;
      DB.rowsFor.treatment_setup_submissions = [{ id: "sub-1" }];
      const retry = await PATHS[2]!.run(UNIT_ID, "multiplex");
      expect(retry.error).not.toBe(XCELL_ROLLOUT_OFF_MESSAGE);
      expect(ROLLOUT.reads).toBe(0);
      DB.rowsFor.treatment_setup_submissions = [];
      const fresh = await PATHS[2]!.run(UNIT_ID, "multiplex");
      expect(fresh.error).toBe(XCELL_ROLLOUT_OFF_MESSAGE);
    });
  });
  // A LOST-ANSWER RETRY on an EXISTING block whose unit was changed by someone else since: the block no longer stores this unit, so the
  // existing-block exemption cannot recognise it.
  describe("a retry whose block now stores ANOTHER unit", () => {
    const otherUnit = () => { DB.rowsFor.session_blocks = [{ studio_machine_id: "22222222-2222-4222-8222-222222222222" }]; };
    it("whole-setup submission: a committed receipt for the key is REPLAYED, never refused, and the rollout is not read", async () => {
      for (const v of ["off", "error"] as const) {
        arrange(PUR); otherUnit(); ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
        DB.rowsFor.treatment_setup_submissions = [{ id: "sub-1" }];
        const out = await PATHS[2]!.run(UNIT_ID, "multiplex");
        // The fixture's readings are not valid for this mode, so the save is rejected by validation AFTER the guard: what matters is that
        // the guard let a receipted retry through (neither refusal message) without reading the rollout.
        expect(out.error, v).not.toBe(XCELL_ROLLOUT_OFF_MESSAGE);
        expect(out.error, v).not.toBe(ROLLOUT_UNAVAILABLE_MESSAGE_SAVE);
        expect(out.error, v).not.toBe(XCELL_RECEIPT_UNKNOWN_MESSAGE);
        expect(ROLLOUT.reads, v).toBe(0);
      }
    });
    it("whole-setup submission: NO receipt for the key is refused as before; a failed receipt read is refused as unknown, sending nothing", async () => {
      arrange(PUR); otherUnit(); ROLLOUT.value = "off";
      DB.rowsFor.treatment_setup_submissions = [];
      const none = await PATHS[2]!.run(UNIT_ID, "multiplex");
      expect(none.error).toBe(XCELL_ROLLOUT_OFF_MESSAGE);
      DB.calls = []; DB.errorFor.treatment_setup_submissions = { message: "boom" };
      const unknown = await PATHS[2]!.run(UNIT_ID, "multiplex");
      expect(unknown.error).toBe(XCELL_RECEIPT_UNKNOWN_MESSAGE);
      expect(DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity")).toHaveLength(0);
    });
    it("the identity command cannot read its receipt, so its refusals never claim an earlier attempt saved nothing", async () => {
      arrange(PUR); otherUnit(); ROLLOUT.value = "off";
      const off = await PATHS[0]!.run(UNIT_ID, "multiplex");
      expect(off.error).toBe(XCELL_ROLLOUT_OFF_MESSAGE_UNCERTAIN);
      ROLLOUT.value = "error";
      const err = await PATHS[0]!.run(UNIT_ID, "multiplex");
      expect(err.error).toBe(ROLLOUT_UNAVAILABLE_MESSAGE_UNCERTAIN);
      for (const m of [off.error, err.error]) { expect(m).toContain("reload the chart"); expect(m).not.toContain("Nothing was saved"); }
      expect(DB.calls.filter((c) => c.fn === "record_block_machine_identity")).toHaveLength(0);
    });
    it("the single group save has no retry key, so it keeps the definitive wording", async () => {
      arrange(PUR); otherUnit(); ROLLOUT.value = "off";
      const out = await PATHS[1]!.run(UNIT_ID, "multiplex");
      expect(out.error).toBe(XCELL_ROLLOUT_OFF_MESSAGE);
    });
  });
});
