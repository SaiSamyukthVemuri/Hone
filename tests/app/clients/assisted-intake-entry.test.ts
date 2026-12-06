import { beforeEach, describe, expect, it, vi } from "vitest";
type Row = Record<string, unknown>;
type DbState = {
  clients: Row[];
  intakes: Row[];
  failIntakeUpdateWith?: { message: string; code?: string } | null;
  updates: Array<{ patch: Row; matched: number }>;
};
function makeFakeSupabase(state: DbState) {
  function rowsFor(table: string): Row[] {
    if (table === "clients") return state.clients;
    if (table === "client_intake_forms") return state.intakes;
    throw new Error(`fake supabase: unexpected table ${table}`);
  }
  function selectChain(table: string, cols: string) {
    const predicates: Array<(r: Row) => boolean> = [];
    const chain = {
      eq(col: string, val: unknown) {
        predicates.push((r) => r[col] === val);
        return chain;
      },
      is(col: string, val: unknown) {
        return chain.eq(col, val);
      },
      async maybeSingle() {
        const found = rowsFor(table).filter((r) => predicates.every((p) => p(r)));
        if (found.length === 0) return { data: null, error: null };
        const projection = cols.split(",").map((c) => c.trim());
        return {
          data: Object.fromEntries(
            projection.map((c) => [c, found[0][c]]),
          ) as Row,
          error: null,
        };
      },
    };
    return chain;
  }
  return {
    async rpc(fn: string, args: Record<string, unknown>) {
      if (fn !== "write_intake_revision") throw new Error("unexpected writer");
      if (state.failIntakeUpdateWith) {
        const error = state.failIntakeUpdateWith; state.failIntakeUpdateWith = null;
        return { data: null, error };
      }
      const matched = state.intakes.filter((r) => r.id === args.p_intake_id && r.studio_id === args.p_studio_id && r.client_id === args.p_client_id && !r.deleted_at);
      if (matched.length !== 1) return { data: [{ outcome: "not_available", new_revision: null }], error: null };
      const row = matched[0];
      if (row.status !== "in_progress") return { data: [{ outcome: "terminal", new_revision: null }], error: null };
      if (String(row.revision) !== args.p_expected_revision) return { data: [{ outcome: "conflict", new_revision: null }], error: null };
      const patch = { responses: args.p_responses, current_step: args.p_step };
      Object.assign(row, patch); row.revision = Number(row.revision) + 1;
      row.updated_at = new Date(Date.parse(String(row.updated_at)) + 1000).toISOString();
      state.updates.push({ patch, matched: 1 });
      return { data: [{ outcome: "saved", new_revision: String(row.revision) }], error: null };
    },
    from(table: string) {
      return {
        select: (cols: string) => selectChain(table, cols),
      };
    },
  };
}
const STUDIO = "studio-1";
const CLIENT = "client-1";
const OTHER_CLIENT = "client-2";
const INTAKE = "intake-1";
const OTHER_INTAKE = "intake-2";
const PRAC_A = "prac-a";
const PRAC_B = "prac-b";
const T0 = "2026-08-07T10:00:00.000Z";
const state: DbState = {
  clients: [],
  intakes: [],
  failIntakeUpdateWith: null,
  updates: [],
};
const {
  createClientSpy,
  createAdminClientSpy,
  getCurrentPractitionerWithStudio,
  generateIntakeLinkUrl,
  stampIntakeLinkIssued,
} = vi.hoisted(() => ({
  createClientSpy: vi.fn(),
  createAdminClientSpy: vi.fn(),
  getCurrentPractitionerWithStudio: vi.fn(),
  generateIntakeLinkUrl: vi.fn(),
  stampIntakeLinkIssued: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: createClientSpy }));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: createAdminClientSpy,
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio,
}));
vi.mock("@/lib/intake/queries", () => ({
  generateIntakeLinkUrl,
  stampIntakeLinkIssued,
}));
vi.mock("@/lib/app-origin", () => ({
  getRequiredAppOrigin: () => "https://app.example.test",
}));
import {
  handOffAssistedIntakeAction,
  saveAssistedIntakeStepAction,
} from "@/app/(app)/clients/[id]/intake/actions";
import { PRACTITIONER_ASSISTED_ENTRY } from "@/lib/intake/entry-provenance";
import { ELECTROLYSIS_ACKNOWLEDGEMENT } from "@/lib/intake/acknowledgements";
import { TOTAL_STEPS } from "@/lib/intake/questions";
const KEY = PRACTITIONER_ASSISTED_ENTRY.id;
const ACK = ELECTROLYSIS_ACKNOWLEDGEMENT.id;
const CHLOE = { practitioner_id: PRAC_A, display_name: "Chloe Baca" };
function intakeRow(over: Partial<Row> = {}): Row {
  return {
    id: INTAKE,
    studio_id: STUDIO,
    client_id: CLIENT,
    status: "in_progress",
    current_step: 1,
    responses: {},
    submitted_at: null,
    reviewed_at: null,
    reviewed_by: null,
    deleted_at: null,
    updated_at: T0,
    revision: 0,
    questionnaire_snapshot: null,
    ...over,
  };
}
function currentIntake(id = INTAKE): Row {
  return state.intakes.find((r) => r.id === id)!;
}
function storedResponses(id = INTAKE): Record<string, unknown> {
  return currentIntake(id).responses as Record<string, unknown>;
}
function provenance(id = INTAKE): Record<string, unknown> | undefined {
  return storedResponses(id)[KEY] as Record<string, unknown> | undefined;
}
async function save(over: Partial<Parameters<typeof saveAssistedIntakeStepAction>[0]> = {}) {
  const fallbackToken = state.intakes.find((r) => r.id === INTAKE)?.revision;
  return saveAssistedIntakeStepAction({
    intakeId: INTAKE,
    clientId: CLIENT,
    step: 1,
    responses: { legal_name: "Dana Reyes" },
    expectedRevision: String(fallbackToken ?? "0"),
    ...over,
  });
}
function handoffFd(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  f.set("intake_id", INTAKE);
  f.set("client_id", CLIENT);
  f.set("expected_revision", String(state.intakes.find((r) => r.id === INTAKE)?.revision ?? "0"));
  for (const [k, v] of Object.entries(over)) f.set(k, v);
  return f;
}
function asPractitioner(id: string, name: string, active = true) {
  getCurrentPractitionerWithStudio.mockResolvedValue({
    practitioner: { id, active, display_name: name, email: `${id}@x.test` },
    studio: { id: STUDIO },
  });
}
function asOtherStudioPractitioner() {
  getCurrentPractitionerWithStudio.mockResolvedValue({
    practitioner: { id: PRAC_B, active: true, display_name: "Other", email: "o@x" },
    studio: { id: "studio-other" },
  });
}
function addOtherClient() {
  state.clients.push({ id: OTHER_CLIENT, studio_id: STUDIO, name: "Other", email: null });
}
const forgedProvenance = (practitioner_id: string, display_name: string, at: string) => ({
  mode: "practitioner_assisted",
  version: "v1",
  started_at: at,
  started_by: { practitioner_id, display_name },
  last_updated_at: at,
  last_updated_by: { practitioner_id, display_name },
});
const ackRecord = (over: Row) => ({
  id: ACK,
  version: "v1",
  wording: ELECTROLYSIS_ACKNOWLEDGEMENT.wording,
  ...over,
});
createAdminClientSpy.mockImplementation(() => makeFakeSupabase(state));
createClientSpy.mockImplementation(async () => makeFakeSupabase(state));
generateIntakeLinkUrl.mockReturnValue("https://app.example.test/intake/tok-abc");
stampIntakeLinkIssued.mockResolvedValue(undefined);
beforeEach(() => {
  state.clients = [{ id: CLIENT, studio_id: STUDIO, name: "Dana", email: null }];
  state.intakes = [intakeRow()];
  state.failIntakeUpdateWith = null;
  state.updates = [];
  vi.clearAllMocks();
  asPractitioner(PRAC_A, "Chloe Baca");
});
describe("1. recording the questionnaire", () => {
  it("an active practitioner records answers and provenance in one write, with server-produced timestamps, through the service client only after authorization", async () => {
    const before = Date.now();
    const res = await save({ responses: { legal_name: "Dana Reyes" } });
    expect(res.ok).toBe(true);
    expect(createAdminClientSpy).toHaveBeenCalledTimes(1);
    expect(storedResponses().legal_name).toBe("Dana Reyes");
    expect(provenance()).toMatchObject({
      mode: "practitioner_assisted",
      version: "v1",
      started_by: CHLOE,
      last_updated_by: CHLOE,
    });
    expect(state.updates).toHaveLength(1);
    const started = Date.parse(String(provenance()!.started_at));
    expect(Number.isNaN(started)).toBe(false);
    expect(started).toBeGreaterThanOrEqual(before - 5_000);
    expect(started).toBeLessThanOrEqual(Date.now() + 5_000);
    for (const u of state.updates) {
      expect(u.patch).not.toHaveProperty("status");
      expect(u.patch).not.toHaveProperty("submitted_at");
      expect(u.patch).not.toHaveProperty("reviewed_by");
      expect(u.patch).not.toHaveProperty("reviewed_at");
    }
    expect(currentIntake().status).toBe("in_progress");
    expect(currentIntake().submitted_at).toBeNull();
  });
  it("the actor is taken from the SESSION, never from the request", async () => {
    const res = await save({
      responses: {
        legal_name: "Dana Reyes",
        practitioner_id: "prac-evil",
        studio_id: "studio-evil",
        entered_by: "prac-evil",
        [KEY]: forgedProvenance("prac-evil", "Mallory", "1999-01-01T00:00:00.000Z"),
      } as Record<string, unknown>,
    });
    expect(res.ok).toBe(true);
    const stored = storedResponses();
    expect(stored).not.toHaveProperty("practitioner_id");
    expect(stored).not.toHaveProperty("studio_id");
    expect(stored).not.toHaveProperty("entered_by");
    expect(provenance()).toMatchObject({
      started_by: CHLOE,
      last_updated_by: CHLOE,
    });
    for (const forged of ["prac-evil", "Mallory", "1999"]) {
      expect(JSON.stringify(provenance())).not.toContain(forged);
    }
  });
  it("unknown (non-question) keys are dropped; answers already given through the client's own link are preserved", async () => {
    currentIntake().responses = { pronouns: "they/them" };
    await save({ responses: { legal_name: "Dana", not_a_question: "x" } });
    expect(storedResponses()).not.toHaveProperty("not_a_question");
    expect(storedResponses().pronouns).toBe("they/them");
    expect(storedResponses().legal_name).toBe("Dana");
  });
});
describe("2. the client-owned boundary", () => {
  const CLIENT_OWNED = [
    "ack_not_a_substitute",
    "ack_accurate",
    "ack_understands_risk",
    "ack_will_update",
    ELECTROLYSIS_ACKNOWLEDGEMENT.questionKey,
  ];
  it.each<[string, Partial<Parameters<typeof saveAssistedIntakeStepAction>[0]>]>([
    ...CLIENT_OWNED.map((key): [string, Partial<Parameters<typeof saveAssistedIntakeStepAction>[0]>] => [
      `carrying ${key}`,
      { responses: { legal_name: "Dana", [key]: true } },
    ]),
    ["that would author the acknowledgement RECORD", { responses: { legal_name: "Dana", [ACK]: ackRecord({ accepted: true }) } }],
    ["that addresses the acknowledgements step at all", { step: TOTAL_STEPS }],
  ])("refuses an assisted save %s", async (_label, over) => {
    const res = await save(over);
    expect(res.ok).toBe(false);
    expect(state.updates).toHaveLength(0);
    expect(storedResponses()).toEqual({});
  });
  it("does NOT refuse a payload that merely echoes the client's stored answers", async () => {
    const clientRecord = ackRecord({ accepted: false });
    currentIntake().responses = {
      ack_accurate: true,
      ack_will_update: false,
      [ACK]: clientRecord,
    };
    const res = await save({
      responses: {
        ack_accurate: true,
        ack_will_update: false,
        [ACK]: { ...clientRecord },
        legal_name: "Dana Reyes",
      } as Record<string, unknown>,
      expectedRevision: String(currentIntake().revision),
    });
    expect(res.ok).toBe(true);
    expect(storedResponses().legal_name).toBe("Dana Reyes");
    expect(storedResponses().ack_accurate).toBe(true);
    expect(storedResponses().ack_will_update).toBe(false);
    expect(storedResponses()[ACK]).toEqual(clientRecord);
  });
  it("still refuses when the payload would FLIP a client answer", async () => {
    currentIntake().responses = { ack_accurate: false };
    const res = await save({
      responses: { legal_name: "Dana", ack_accurate: true } as Record<string, unknown>,
      expectedRevision: String(currentIntake().revision),
    });
    expect(res.ok).toBe(false);
    expect(state.updates).toHaveLength(0);
    expect(storedResponses().ack_accurate).toBe(false);
  });
  it("an existing client acknowledgement survives an assisted save untouched", async () => {
    const record = ackRecord({ accepted: true, accepted_at: "2026-08-01T09:00:00.000Z" });
    currentIntake().responses = {
      [ACK]: record,
      ack_accurate: true,
    };
    const res = await save({ responses: { legal_name: "Dana" } });
    expect(res.ok).toBe(true);
    expect(storedResponses()[ACK]).toEqual(record);
    expect(storedResponses().ack_accurate).toBe(true);
  });
});
describe("3. authorization", () => {
  it.each<[string, () => void, Partial<Parameters<typeof saveAssistedIntakeStepAction>[0]>]>([
    ["an inactive practitioner", () => asPractitioner(PRAC_A, "Chloe Baca", false), {}],
    ["a practitioner from another studio", asOtherStudioPractitioner, {}],
    ["a wrong client id", addOtherClient, { clientId: OTHER_CLIENT }],
    [
      "an intake belonging to another client",
      () => {
        addOtherClient();
        state.intakes.push(intakeRow({ id: OTHER_INTAKE, client_id: OTHER_CLIENT }));
      },
      { intakeId: OTHER_INTAKE },
    ],
  ])("%s is denied", async (_label, arrange, over) => {
    arrange();
    const res = await save(over);
    expect(res.ok).toBe(false);
    expect(state.updates).toHaveLength(0);
  });
  it("a deleted, submitted, reviewed, other-client, other-studio or absent intake is refused, unwritten, and every refusal reads the same", async () => {
    async function refusalFor(mutate: (row: Row) => void): Promise<string> {
      state.intakes = [intakeRow({ responses: { legal_name: "Original" } })];
      const token = String(currentIntake().revision);
      mutate(currentIntake());
      const res = await save({ responses: { legal_name: "Rewritten" }, expectedRevision: token });
      expect(res.ok).toBe(false);
      expect(state.updates).toHaveLength(0);
      expect(storedResponses().legal_name).toBe("Original");
      return res.ok ? "" : res.error;
    }
    addOtherClient();
    const causes: string[] = [];
    causes.push(await refusalFor((r) => { r.deleted_at = "2026-08-01T00:00:00.000Z"; }));
    causes.push(await refusalFor((r) => { r.status = "submitted"; }));
    causes.push(await refusalFor((r) => { r.status = "reviewed"; }));
    causes.push(await refusalFor((r) => { r.client_id = OTHER_CLIENT; }));
    causes.push(await refusalFor((r) => { r.studio_id = "studio-other"; }));
    state.intakes = [];
    const absent = await save({ expectedRevision: "0" });
    expect(absent.ok).toBe(false);
    causes.push(absent.ok ? "" : absent.error);
    expect(new Set(causes).size).toBe(1);
    expect(causes[0]).not.toMatch(/deleted|submitted|reviewed|studio|client_id/i);
  });
  it("returns no raw provider text when the database errors", async () => {
    state.failIntakeUpdateWith = {
      message: 'permission denied for relation client_intake_forms',
      code: "42501",
    };
    const res = await save();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).not.toMatch(/permission denied|relation|42501/i);
    }
  });
});
describe("4. more than one practitioner", () => {
  it("A starts, B continues: started_by stays A, last_updated_by becomes B, and B cannot erase or overwrite who started", async () => {
    await save({ responses: { legal_name: "Dana" } });
    const first = provenance()!;
    expect(first.started_by).toMatchObject({ practitioner_id: PRAC_A });
    asPractitioner(PRAC_B, "Jane Doe");
    const res = await save({
      responses: {
        pronouns: "they/them",
        [KEY]: forgedProvenance(PRAC_B, "Jane Doe", "2030-01-01T00:00:00.000Z"),
      } as Record<string, unknown>,
      expectedRevision: String(currentIntake().revision),
    });
    expect(res.ok).toBe(true);
    const second = provenance()!;
    expect(second.started_by).toMatchObject(CHLOE);
    expect(second.started_at).toBe(first.started_at);
    expect(second.last_updated_by).toMatchObject({
      practitioner_id: PRAC_B,
      display_name: "Jane Doe",
    });
  });
});
describe("5. optimistic concurrency", () => {
  it("a stale token is refused and the row is left alone; the fresh token from the previous save succeeds", async () => {
    const first = await save();
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const afterFirst = JSON.parse(JSON.stringify(storedResponses()));
    const stale = await save({
      responses: { pronouns: "she/her" },
      expectedRevision: "0",
    });
    expect(stale.ok).toBe(false);
    expect(storedResponses()).toEqual(afterFirst);
    const res = await save({
      responses: { pronouns: "she/her" },
      expectedRevision: first.revision,
    });
    expect(res.ok).toBe(true);
    expect(storedResponses().pronouns).toBe("she/her");
  });
});
describe("6. handoff", () => {
  it("stamps handoff, advances to the client's step, and mints the client link after the write", async () => {
    await save();
    const res = await handOffAssistedIntakeAction(handoffFd());
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.intakeUrl).toContain("/intake/");
    expect(generateIntakeLinkUrl).toHaveBeenCalledTimes(1);
    const p = provenance()!;
    expect(p.handoff_by).toMatchObject({ practitioner_id: PRAC_A });
    expect(typeof p.handoff_at).toBe("string");
    expect(currentIntake().current_step).toBe(TOTAL_STEPS);
    expect(currentIntake().status, "handoff never submits").toBe("in_progress");
    expect(currentIntake().submitted_at).toBeNull();
    for (const u of state.updates) {
      expect(u.patch).not.toHaveProperty("status");
      expect(u.patch).not.toHaveProperty("submitted_at");
    }
  });
  it("handoff does not move last_updated_by", async () => {
    await save();
    const before = provenance()!;
    asPractitioner(PRAC_B, "Jane Doe");
    await handOffAssistedIntakeAction(handoffFd());
    const after = provenance()!;
    expect(after.last_updated_by).toEqual(before.last_updated_by);
    expect(after.last_updated_at).toBe(before.last_updated_at);
    expect(after.handoff_by).toMatchObject({ practitioner_id: PRAC_B });
  });
  it("invents no provenance when nothing was recorded", async () => {
    const res = await handOffAssistedIntakeAction(handoffFd());
    expect(res.ok).toBe(true);
    expect(provenance()).toBeUndefined();
  });
  it.each<[string, () => void]>([
    ["another studio's client", asOtherStudioPractitioner],
    [
      "a submitted intake",
      () => {
        currentIntake().status = "submitted";
      },
    ],
  ])("is denied for %s, without writing or minting a link", async (_label, arrange) => {
    arrange();
    const res = await handOffAssistedIntakeAction(handoffFd());
    expect(res.ok).toBe(false);
    expect(state.updates).toHaveLength(0);
    expect(generateIntakeLinkUrl).not.toHaveBeenCalled();
  });
});
describe("4332229852 whole-map draft navigation", () => {
  it.each(["historic-unknown", false, { legacy: "unknown" }])("preserves unchanged legacy %j posted with the whole assisted map", async (legacy) => {
    state.intakes = [intakeRow({ responses: { has_allergies: legacy, legal_name: "Before" } })];
    const wholeMap = JSON.parse(JSON.stringify(storedResponses()));
    const result = await save({ step: 1, responses: { ...wholeMap, legal_name: "After" } });
    expect(result.ok).toBe(true);
    expect(storedResponses().legal_name).toBe("After");
    expect(storedResponses().has_allergies).toEqual(legacy);
    const before = JSON.stringify(currentIntake());
    const rejected = await save({ step: 3, responses: { ...storedResponses(), has_allergies: "new-invalid" } });
    expect(rejected.ok).toBe(false);
    expect(JSON.stringify(currentIntake())).toBe(before);
    expect((await save({ step: 3, responses: { ...storedResponses(), has_allergies: "no" } })).ok).toBe(true);
  });
});
describe("0246 assisted snapshot authority", () => {
  it("known catalogue retains CAS and client-owned refusal without accepting supplied catalogue text", async () => {
    const { ISSUED_QUESTIONNAIRE } = await import("@/lib/intake/questionnaire");
    state.intakes = [intakeRow({ questionnaire_snapshot: structuredClone(ISSUED_QUESTIONNAIRE) })];
    expect((await save({ step: 1, responses: { legal_name: "Synthetic", questionnaire_snapshot: { forged: true } } })).ok).toBe(true);
    expect(storedResponses()).not.toHaveProperty("questionnaire_snapshot");
    expect(currentIntake().questionnaire_snapshot).toEqual(ISSUED_QUESTIONNAIRE);
    const before = JSON.stringify(currentIntake());
    expect((await save({ step: 1, responses: { ack_accurate: true } })).ok).toBe(false);
    expect(JSON.stringify(currentIntake())).toBe(before);
  });
  it.each([{}, { schema_version: 99 }, undefined])("refuses snapshot %j on save and handoff without stamping or minting a link", async (snapshot) => {
    state.intakes = [intakeRow({ questionnaire_snapshot: snapshot })];
    const before = JSON.stringify(currentIntake());
    expect((await save({ step: 1, responses: { legal_name: "Unsaved" } })).ok).toBe(false);
    expect((await handOffAssistedIntakeAction(handoffFd())).ok).toBe(false);
    expect(JSON.stringify(currentIntake())).toBe(before);
    expect(generateIntakeLinkUrl).not.toHaveBeenCalled();
  });
});
