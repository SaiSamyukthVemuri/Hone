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
});

describe("ownership cannot be submitted", () => {
  it("loadMachineSetupContext accepts the ROUTE SUBJECT and no ownership", async () => {
    const body = readFileSync(
      path.resolve(
        __dirname,
        "../../../app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions.ts",
      ),
      "utf8",
    );
    const sig = /export async function loadMachineSetupContext\(([\s\S]*?)\)\s*:\s*Promise/.exec(
      body,
    );
    expect(sig, "the loader's signature must be findable").not.toBeNull();
    expect(sig![1]).toMatch(/clientId: string;/);
    expect(sig![1]).toMatch(/sessionId: string;/);
    expect(sig![1]).not.toMatch(/studioId/);
    expect(sig![1]).not.toMatch(/practitionerId/);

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
    for (const shape of ["choice", "input"]) {
      expect(CODE).not.toMatch(
        new RegExp(`${shape}\\.(studioId|practitionerId)`),
      );
    }
    expect(CODE).toContain("getCurrentPractitionerWithStudio");
  });

  it("no exported action's parameter object declares an ownership field", () => {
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
  const LISTED_STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const OTHER_STUDIO = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  beforeEach(() => { ROLLOUT.value = "on"; });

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
    if (!r.ok) expect(r.error).toMatch(/already has its xCell registered/);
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
    DB.rowsFor.studio_machines = [];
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
    DB.rowsFor.studio_machines = [];
    DB.rpcError = { message: 'duplicate key value violates unique constraint "studio_machines_studio_display_name_uniq"', code: "23505" };
    const r = await actions.registerMachineAction({ profileId: PUR, displayName: "Dectro xCell" });
    expect(r).toMatchObject({ ok: false, code: "rejected", error: "This studio already has its xCell registered." });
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
      if (!r.ok) expect(r.error).not.toBe("This studio already has its xCell registered.");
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
    DB.rowsFor.machine_profile_mode_contract = [];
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
  it("the studio the gate tests is the authenticated scope's, never a posted value", () => {
    const body = CODE.slice(CODE.indexOf("export async function registerMachineAction"));
    expect(body).toContain("xcellRegistrationState(scope.studioId)");
    expect(body).not.toMatch(/xcellRegistrationState\(input\./);
  });

  it("the owner check stays in the database command, and the settings page itself shows only the owner notice to anyone else", () => {
    expect(CODE).toContain("registerStudioMachine(db");
    const page = readFileSync(path.resolve(__dirname, "../../../app/(app)/settings/machines/page.tsx"), "utf8");
    expect(page).toMatch(/role !== "owner"[\s\S]{0,120}OwnerOnlyNotice/);
  });
});

describe("the prior-setup read is scoped to the ROUTE CLIENT, not the studio", () => {
  beforeEach(() => {
    LINEAGE.calls.length = 0;
    LINEAGE.throws = null;
  });

  it("AUTHORIZES the route client against the server-derived studio", async () => {
    signIn("studio-fett", "pract-owner-a");
    await actions.loadMachineSetupContext(ROUTE);
    expect(LINEAGE.calls).toEqual([
      {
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
    expect(calls).toHaveLength(1);
    expect(
      DB.calls.filter((c) => c.fn === "record_treatment_setup_group"),
    ).toHaveLength(0);

    const args = calls[0]!.args as Record<string, unknown>;
    expect(args.p_block_id).toBe("block-1");
    expect(args.p_studio_machine_id).toBe("dev-1");
    expect(args.p_mode_key).toBe("galvanic");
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
    expect(readings[0]!.native_unit).toBeTruthy();
    expect(typeof readings[0]!.decimals).toBe("number");
    expect(readings[0]!.value).toBe("120");
  });

  it("refuses the WHOLE save when any group has an impossible field", async () => {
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
    expect(
      DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity"),
    ).toHaveLength(0);
  });

  it("reports a REUSED submission as reused, not as a fresh save", async () => {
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
    expect(out.captures).toBe(2);
    expect(out.written).toBe(5);
  });

  it("refuses a save that reports no submission id", async () => {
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
    expect(CONNECTED).toMatch(
      /recordSetupSubmissionAction\(\{\s*\.\.\.input,\s*clientId,\s*sessionId,(\s*expectedUpdatedAt: blockVersion \?\? null,)?\s*\}\)/,
    );
    for (const field of ["blockId:", "machineId:", "modeKey:", "groups:"]) {
      expect(
        CONNECTED.includes(`recordSetupSubmissionAction({\n        ${field}`),
        `${field} must not be enumerated at the call site`,
      ).toBe(false);
    }
  });

  it("returns the reuse flag and the counts to the form", () => {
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
    expect(ENTRY).toMatch(/keyForSave\(save,/);
    const direct = ENTRY.match(/crypto\.randomUUID\(\)/g) ?? [];
    expect(direct.length, "the key must come from keyForSave").toBe(1);
    expect(ENTRY).toMatch(/keyForSave\(save, mintKey \?\? \(\(\) => crypto\.randomUUID\(\)\)\)/);
  });

  it("sends it as the save's idempotency key", () => {
    expect(ENTRY).toMatch(/idempotencyKey: key/);
  });

  it("sends ONE call, not one per group", () => {
    const submit = ENTRY.slice(ENTRY.indexOf("async function submit()")).split(
      "\n  }\n",
    )[0]!;
    expect(submit).not.toMatch(/for\s*\(/);
    expect((submit.match(/await onRecord\(/g) ?? []).length).toBe(1);
  });
});

describe("reading metadata is DERIVED from the profile, never accepted", () => {
  it("refuses a field the profile does not have", async () => {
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
    expect(out.ok ? "" : out.error).toMatch(/has no field/i);
    expect(out.ok ? "" : out.error).toMatch(/not_a_real_field/);
  });

  it("accepts no unit or precision from the caller, by type and by source", () => {
    const src = readFileSync(
      path.resolve(__dirname, "../../../lib/machines/machine-queries.ts"),
      "utf8",
    );
    const sub = /export type ReadingSubmission = \{[\s\S]*?\n\};/.exec(src);
    expect(sub).not.toBeNull();
    expect(sub![0]).not.toMatch(/nativeUnit/);
    expect(sub![0]).not.toMatch(/decimals/);

    const validator = readFileSync(
      path.resolve(__dirname, "../../../lib/machines/validate-submitted-readings.ts"),
      "utf8",
    );
    expect(validator).toMatch(/nativeUnit: checked\.field\.unit/);
    expect(validator).toMatch(/decimals: checked\.field\.decimals/);
    expect(validator).toMatch(/validateReading\(/);
    expect(validator).toMatch(/version: device\.profileVersion/);
  });
});

describe("the synthetic demo profile cannot reach production", () => {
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

  it.each([
    ["VERCEL", "1"],
    ["VERCEL_ENV", "production"],
    ["VERCEL_ENV", "preview"],
    ["VERCEL_ENV", "development"],
    ["AWS_REGION", "us-east-1"],
    ["AWS_EXECUTION_ENV", "AWS_Lambda_nodejs20.x"],
    ["KUBERNETES_SERVICE_HOST", "10.0.0.1"],
  ])("is OFF in a deployed runtime EVEN IF the flag leaked there: %s=%s", (k, v) => {
    expect(
      synthetic.syntheticProfileEnabled({
        ...base,
        [k]: v,
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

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
    const deployedAndHosted = {
      HONE_SYNTHETIC_MACHINE_PROFILE: "1",
      VERCEL_ENV: "production",
      NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
    } as unknown as NodeJS.ProcessEnv;
    expect(synthetic.syntheticProfileEnabled(deployedAndHosted)).toBe(false);
    expect(
      synthetic.syntheticProfileEnabled({
        ...base,
        VERCEL_ENV: "production",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      synthetic.syntheticProfileEnabled({
        HONE_SYNTHETIC_MACHINE_PROFILE: "1",
        NEXT_PUBLIC_SUPABASE_URL: "https://abcdefgh.supabase.co",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it("NODE_ENV=production no longer closes the gate, and that is the point", () => {
    expect(
      synthetic.syntheticProfileEnabled({
        ...base,
        NODE_ENV: "production",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
    expect(
      synthetic.syntheticProfileEnabled({
        HONE_SYNTHETIC_MACHINE_PROFILE: "1",
        NODE_ENV: "production",
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it("keeps the deployed-runtime predicate identical to the four it copies", () => {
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
    const realActiveIds = realBefore.filter((p) => p.availability === "active").map((p) => p.profileId).sort();
    expect(realActiveIds).toEqual(["dectro-apilus:junior-3g", "dectro-apilus:senior-3g", "dectro-apilus:xcell-pur"]);
    const on = synthetic.catalogueForRuntime(base);
    const fixtures = on.filter((p) => p.profileId.startsWith("synthetic:"));
    expect(fixtures.map((p) => p.profileId).sort()).toEqual(expectedSyntheticIds);
    expect(fixtures.every((p) => p.availability === "active")).toBe(true);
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
      expect(off.filter((p) => p.availability === "active").map((p) => p.profileId).sort(), label).toEqual(realActiveIds);
      off.forEach((profile, index) => expect(profile, label).toBe(MACHINE_CATALOGUE[index]));
    }
    expect(MACHINE_CATALOGUE).toEqual(realBefore);
  });

  it("the second model DISAGREES with the first, which is its whole purpose", () => {
    const single = synthetic.SYNTHETIC_SINGLE_PROBE;
    const multi = synthetic.SYNTHETIC_DEMO_PROFILE;

    const fieldsOf = (p: typeof single) =>
      new Map(p.modes[0]!.fields.map((f) => [f.key, f]));
    const a = fieldsOf(multi);
    const b = fieldsOf(single);

    expect([...b.keys()]).toContain("current");
    expect([...a.keys()]).toContain("current");
    expect(b.get("current")!.unit).not.toBe(a.get("current")!.unit);
    expect(b.get("current")!.decimals).not.toBe(a.get("current")!.decimals);
    expect([...b.keys()]).toContain("pulse_width");
    expect([...a.keys()]).not.toContain("pulse_width");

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

    const f = (m: typeof blend) => new Map(m.fields.map((x) => [x.key, x]));
    const a = f(blend);
    const b = f(therm);

    expect([...a.keys()]).toContain("current");
    expect([...b.keys()]).toContain("current");
    expect(b.get("current")!.unit).not.toBe(a.get("current")!.unit);
    expect(b.get("current")!.decimals).not.toBe(a.get("current")!.decimals);
    expect([...a.keys()]).toContain("pulse_width");
    expect([...b.keys()]).not.toContain("pulse_width");
    expect([...b.keys()]).toContain("intensity");
    expect([...a.keys()]).not.toContain("intensity");

    for (const m of single.modes) {
      expect(m.requiresInstalledOption, `${m.key} must need no option`).toBeUndefined();
      expect(m.availability, `${m.key} must be active to be offered`).toBe("active");
    }
  });

  it("the second model is also explicitly synthetic, never a borrowed family", () => {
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
    expect(rpcs).toEqual([]);
    expect(CODE).toContain("@/lib/machines/machine-queries");
  });
});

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
    expect(ctx.rememberedUnavailable?.reason).not.toMatch(/no longer registered/i);
    expect(ctx.remembered, "nothing may be selected on unverified ground").toBeNull();
  });

  it("CONTROL: when the inventory IS readable and the unit is absent, it says so", async () => {
    signIn("studio-1", "pract-1");
    DB.rowsFor.practitioners = REMEMBERED;
    DB.rowsFor.studio_machines = [];

    const ctx = await actions.loadMachineSetupContext(ROUTE);

    expect(ctx.rememberedUnavailable?.deviceId).toBe("room-9");
    expect(ctx.rememberedUnavailable?.reason).toMatch(/no longer registered/i);
  });

  it("a readable inventory containing the unit selects it normally", async () => {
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
    expect(
      ctx.remembered !== null || ctx.rememberedUnavailable !== null,
      "a stored selection must always be either usable or explained",
    ).toBe(true);
  });
});

describe("a RETIRED remembered machine is named as retired, not as missing", () => {
  it("says it was taken out of service, with its name", async () => {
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
    expect(ctx.rememberedUnavailable?.reason).not.toMatch(/no longer registered/i);
  });
});

describe("a failed recorded-captures read is reported, not flattened", () => {

  it("reports unavailable when the read fails", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.errorFor.treatment_setup_readings = { message: "connection reset" };

    const ctx = await actions.loadMachineSetupContext({
      ...ROUTE,
      blockId: "block-1",
    });

    expect(ctx.recordedSetupUnavailable).toBe(true);
    expect(ctx.recordedSetup).toEqual([]);
  });

  it("does NOT report unavailable when the block simply has nothing", async () => {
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
    signIn("studio-fett", "pract-owner-a", "owner");
    const ctx = await actions.loadMachineSetupContext(ROUTE);
    expect(ctx.recordedSetupUnavailable).toBe(false);
  });
});

describe("the prior-unit suggestion fails CLOSED when the remembered-machine read fails", () => {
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
    expect(ctx.remembered).toBeNull();
  });
});

describe("previous-treatment guidance excludes the session being charted", () => {
  it("passes the ROUTE's sessionId as the exclusion", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    await actions.loadMachineSetupContext(ROUTE);

    const call = DB.calls.find((c) => c.fn === "latest_setup_for_client");
    expect(call, "the guidance lookup was not called at all").toBeTruthy();
    expect(call!.args.p_exclude_session_id).toBe(ROUTE.sessionId);
    expect(call!.args.p_client_id).toBe(ROUTE.clientId);
    expect(call!.args.p_studio_id).toBe("studio-fett");
  });

  it("sends a REAL session id, not a placeholder", async () => {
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
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.rowsFor = { treatment_setup_readings: [READING_ROW] };
    const ctx = await actions.loadMachineSetupContext({
      clientId: "client-1",
      sessionId: "session-1",
    });
    expect(ctx.recordedSetup).toEqual([]);
  });

  it("degrades to EMPTY when the read fails, rather than losing the chart", async () => {
    signIn("studio-fett", "pract-owner-a", "owner");
    DB.errorFor = { treatment_setup_readings: { message: "boom" } };
    const ctx = await actions.loadMachineSetupContext({
      clientId: "client-1",
      sessionId: "session-1",
      blockId: "block-1",
    });
    expect(ctx.recordedSetup).toEqual([]);
    expect(ctx.scope).not.toBeNull();
  });

  it("asks for the recorded unit's NAME too, in ONE lookup", async () => {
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
    const openBody = src.slice(
      src.indexOf("const open = useCallback("),
      src.indexOf("if (!ctx) {"),
    );
    expect(openBody.length, "the open callback was not found").toBeGreaterThan(0);
    expect(
      openBody,
      "opening the panel must cost ONE round trip",
    ).not.toMatch(/readingsForBlockAction/);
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

describe("the staleness refusal, narrowed to the revise path", () => {
  it("a NEW group from a stale draft is ACCEPTED, and reaches the database", async () => {
    synthDevice();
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
    expect(
      DB.calls.filter((c) => c.fn === "record_setup_submission_with_identity"),
      "the command ran anyway",
    ).toHaveLength(0);
  });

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

  describe("a same-key retry of a committed write recovers whatever has changed since", () => {
    const STORED_ROW = [{ id: "block-1", machine_profile_id: null, studio_machine_id: UNIT_ID, machine_mode_key: UNIT_MODE }];
    const REPLAY = { ...RECEIPT("v2"), reused: true, machine_mode_key: UNIT_MODE };

    it("the full story: the write commits and its reply is lost, the unit is then retired, the same key recovers the stored result", async () => {
      arrangeUnit();
      DB.rpcError = { message: "fetch failed" };
      const first = await actions.recordBlockMachineIdentityAction(base);
      expect(first).toMatchObject({ ok: false, code: "unknown" });
      DB.calls = [];
      DB.rpcError = null;
      DB.rpcResult = REPLAY;
      arrangeUnit({ retired_at: "2026-11-07T00:00:00Z" });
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

    it("NEGATIVE CONTROL: an inventory failure with nothing stored is unknown and writes nothing", async () => {
      arrangeUnit();
      DB.errorFor.studio_machines = { message: "boom" };
      const out = await actions.recordBlockMachineIdentityAction(base);
      expect(out).toMatchObject({ ok: false, code: "unknown" });
      expect(wrote()).toBe(false);
    });
  });
});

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
      expect(off.restoredSelection?.deviceId).toBe(PUR_UNIT);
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
      expect(ROLLOUT.reads).toBe(before);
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
  describe("a retry whose block now stores ANOTHER unit", () => {
    const otherUnit = () => { DB.rowsFor.session_blocks = [{ studio_machine_id: "22222222-2222-4222-8222-222222222222" }]; };
    it("whole-setup submission: a committed receipt for the key is REPLAYED, never refused, and the rollout is not read", async () => {
      for (const v of ["off", "error"] as const) {
        arrange(PUR); otherUnit(); ROLLOUT.value = v; ROLLOUT.reads = 0; DB.calls = [];
        DB.rowsFor.treatment_setup_submissions = [{ id: "sub-1" }];
        const out = await PATHS[2]!.run(UNIT_ID, "multiplex");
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
