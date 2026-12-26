import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { lastVisitReadings } from "@/app/(app)/clients/[id]/sessions/[sessionId]/last-visit-readings";
import { reuseSources } from "@/lib/sessions/reuse-settings";
import * as actions from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";

const { readingsForBlockAction, readingsForBlockPairAction } = actions;

const db = vi.hoisted(() => ({ identity: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: db.identity }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));

const id = (n: number) => `abcdef01-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [studioId, clientId, sessionId, a, b, machineA, machineB] = [1, 2, 3, 4, 5, 6, 7].map(id);
const staff = { studio: { id: studioId }, practitioner: { id: id(8) } };
const input = { clientId, sessionId, blockIds: [a, b] as [string, string] };
const session = { id: sessionId, studio_id: studioId, client_id: clientId, deleted_at: null as string | null };
const machines = [machineA, machineB].map((machine, i) => ({
  id: machine, studio_id: studioId, machine_profile_id: "fixture", display_name: `Room ${i + 1}`, retired_at: null,
}));
const rows = (blockId: string, machineId = blockId === a ? machineA : machineB) => ({
  data: [{ session_block_id: blockId, studio_machine_id: machineId, value_numeric: blockId === a ? "13" : "29" }],
  error: null,
});

beforeEach(() => {
  vi.resetAllMocks();
  session.deleted_at = null;
  db.identity.mockResolvedValue(staff);
  db.from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {};
    const filter = (key: string, value: unknown) => {
      filters[key] = value;
      return query;
    };
    const query = {
      select: () => query,
      eq: filter,
      is: filter,
      in: filter,
      maybeSingle: async () => ({
        data: table === "sessions" && Object.entries(filters).every(([key, value]) => session[key as keyof typeof session] === value)
          ? { id: sessionId } : null,
      }),
      limit: async () => ({
        data: table === "studio_machines" && filters.studio_id === studioId
          ? machines.filter((m) => (filters.id as string[]).includes(m.id)) : [],
      }),
    };
    return query;
  });
  db.rpc.mockImplementation(async (_name, args) => rows(args.p_block_id));
});

it("discards a late first pair when the single fallback runs in another studio", async () => {
  const started = Promise.withResolvers<void>();
  const first = Promise.withResolvers<ReturnType<typeof rows>>();
  const second = Promise.withResolvers<ReturnType<typeof rows>>();
  db.rpc.mockReturnValueOnce(first.promise).mockImplementationOnce(() => {
    started.resolve();
    return second.promise;
  });

  const lost = Promise.withResolvers<never>();
  const server = Promise.withResolvers<Awaited<ReturnType<typeof readingsForBlockPairAction>>>();
  const pair = vi.spyOn(actions, "readingsForBlockPairAction").mockImplementationOnce((args) => {
    server.resolve(readingsForBlockPairAction(args));
    return Promise.race([server.promise, lost.promise]);
  });
  const single = vi.spyOn(actions, "readingsForBlockAction");
  onTestFinished(() => { pair.mockRestore(); single.mockRestore(); });

  const pending = lastVisitReadings(clientId, sessionId, [a, b]);
  await started.promise;
  expect(db.identity).toHaveBeenCalledTimes(1);
  expect(single).not.toHaveBeenCalled();
  db.identity.mockResolvedValue({ studio: { id: id(9) }, practitioner: { id: id(10) } });
  lost.reject(new Error("reply lost"));
  const result = await pending;
  expect(pair).toHaveBeenCalledExactlyOnceWith(input);
  expect(single).toHaveBeenCalledExactlyOnceWith({ clientId, sessionId, blockId: b });
  expect(await single.mock.results[0].value).toEqual({ ok: false, refused: "unavailable" });
  expect(db.identity).toHaveBeenCalledTimes(2);
  expect(db.rpc.mock.calls.map(([, args]) => args.p_block_id)).toEqual([a, b]);
  expect(db.from.mock.calls).toEqual([["sessions"], ["sessions"]]);
  expect(result).toEqual({ read: {}, names: {} });

  second.resolve(rows(b));
  first.resolve(rows(a));
  expect(await server.promise).toMatchObject({
    [a]: { ok: true, readings: [{ blockId: a }], unitNames: { [machineA]: "Room 1" } },
    [b]: { ok: true, readings: [{ blockId: b }], unitNames: { [machineB]: "Room 2" } },
  });
  expect(result).toEqual({ read: {}, names: {} });
  expect(db.rpc).toHaveBeenCalledTimes(2);
});

describe("Copy last visit reauthorizes the single read after a denied second pair", () => {
  const [c, d] = [id(9), id(10)];
  const blocks = [a, b, c, d];
  const machineFor = (blockId: string) => blockId === a || blockId === b ? machineA : machineB;
  const recorded = blocks.map((blockId) => ({
    block: { id: blockId, studio_machine_id: machineFor(blockId) },
    entries: [],
  }));

  beforeEach(() => {
    db.identity.mockResolvedValueOnce(staff).mockRejectedValueOnce(new Error("membership check failed"));
    db.rpc.mockImplementation(async (_name, args) => rows(args.p_block_id, machineFor(args.p_block_id)));
  });

  it.each(["revoked membership", "a switched studio"])("keeps the first pair and withholds both later choices after %s", async (denial) => {
    if (denial === "revoked membership") db.identity.mockRejectedValueOnce(new Error("membership revoked"));
    else db.identity.mockResolvedValueOnce({ ...staff, studio: { id: id(11) } });

    const { read, names } = await lastVisitReadings(clientId, sessionId, blocks);

    expect(db.identity).toHaveBeenCalledTimes(3);
    expect(db.rpc.mock.calls.map(([, args]) => args.p_block_id)).toEqual([a, b]);
    expect(db.from.mock.calls.filter(([table]) => table === "studio_machines")).toHaveLength(2);
    expect(Object.keys(read)).toEqual([a, b]);
    expect(names).toEqual({ [machineA]: "Room 1" });
    const choices = reuseSources(recorded, read, names);
    expect(choices.map((choice) => choice.unavailable)).toEqual([false, false, true, true]);
    for (const choice of choices.slice(2)) {
      expect(choice).toMatchObject({ readings: [], machine: { readings: [], unitName: null } });
    }
  });

  it("can still read the fourth block when reauthorization succeeds", async () => {
    const { read, names } = await lastVisitReadings(clientId, sessionId, blocks);
    expect(db.rpc.mock.calls.map(([, args]) => args.p_block_id)).toEqual([a, b, d]);
    expect(read[d]).toMatchObject({ unavailable: false, readings: [{ blockId: d, value: { value: 29 } }] });
    expect(names[machineB]).toBe("Room 2");
  });
});

describe("Copy last visit reads two blocks under one checked route", () => {
  it("matches the single-block API with distinct readings and unit labels even if the second finishes first", async () => {
    const single = (blockId: string) => readingsForBlockAction({ clientId, sessionId, blockId });
    const expected = { [a]: await single(a), [b]: await single(b) };
    vi.clearAllMocks();
    const first = Promise.withResolvers<ReturnType<typeof rows>>();
    db.rpc.mockReturnValueOnce(first.promise);
    const result = readingsForBlockPairAction(input);
    await vi.waitFor(() => expect(db.rpc).toHaveBeenCalledTimes(2));
    first.resolve(rows(a));
    const pair = await result;
    expect(pair).toEqual(expected);
    expect(pair?.[a]).toMatchObject({ readings: [{ blockId: a, value: { value: 13 } }], unitNames: { [machineA]: "Room 1" } });
    expect(pair?.[b]).toMatchObject({ readings: [{ blockId: b, value: { value: 29 } }], unitNames: { [machineB]: "Room 2" } });
    expect(db.identity).toHaveBeenCalledTimes(1);
    expect(db.from.mock.calls.filter(([table]) => table === "sessions")).toHaveLength(1);
    for (const blockId of [a, b]) {
      expect(db.rpc).toHaveBeenCalledWith("setup_readings_for_block", { p_session_id: sessionId, p_block_id: blockId });
    }
  });

  it("rejects malformed, duplicate, missing and excess IDs before querying clinical data", async () => {
    for (const bad of [null, {}, { ...input, clientId: "" }, { ...input, sessionId: [sessionId] },
      ...[null, a, [], [a], [a, a.toUpperCase()], [a, null], [a, [b]], [a, b + " "], [a, b, id(10)]].map((blockIds) => ({ ...input, blockIds })),
    ]) {
      expect(await readingsForBlockPairAction(bad as typeof input)).toBeNull();
    }
    expect(db.from).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("fails closed on no identity, a switched studio, another client or session, and deletion", async () => {
    db.identity.mockResolvedValueOnce(null).mockResolvedValueOnce({ studio: { id: id(10) }, practitioner: { id: id(8) } });
    expect(await readingsForBlockPairAction(input)).toBeNull();
    expect(db.from).not.toHaveBeenCalled();
    expect(await readingsForBlockPairAction(input)).toBeNull();
    expect(await readingsForBlockPairAction({ ...input, clientId: id(10) })).toBeNull();
    expect(await readingsForBlockPairAction({ ...input, sessionId: id(10) })).toBeNull();
    session.deleted_at = "2026-01-01";
    expect(await readingsForBlockPairAction(input)).toBeNull();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each([["42501", "access"], ["P0002", "unavailable"]])("keeps a %s refusal local, without a name lookup or retry", async (code, refused) => {
    db.rpc.mockResolvedValueOnce({ data: null, error: { code } });
    const pair = await readingsForBlockPairAction(input);
    expect(pair?.[a]).toEqual({ ok: false, refused });
    expect(pair?.[b]).toMatchObject({ ok: true, readings: [{ blockId: b }] });
    expect(db.rpc).toHaveBeenCalledTimes(2);
    expect(db.from.mock.calls.filter(([table]) => table === "studio_machines")).toHaveLength(1);
  });

  it("never substitutes a second block's session or returns its settings with the authorized block", async () => {
    const otherSession = id(10);
    db.rpc.mockImplementation(async (_name, args) => {
      const expected = args.p_block_id === a ? sessionId : otherSession;
      return args.p_session_id === expected ? rows(args.p_block_id) : { error: { code: "P0002" } };
    });
    const pair = await readingsForBlockPairAction(input);
    expect(pair?.[a]).toMatchObject({ ok: true, readings: [{ blockId: a }] });
    expect(pair?.[b]).toEqual({ ok: false, refused: "unavailable" });
    expect(db.rpc).toHaveBeenCalledWith("setup_readings_for_block", { p_session_id: sessionId, p_block_id: b });
  });

  it("isolates a thrown timeout and checks identity again on the next pair", async () => {
    db.rpc.mockRejectedValueOnce(new Error("timeout"));
    const pair = await readingsForBlockPairAction(input);
    expect(pair?.[a]).toEqual({ ok: false });
    expect(pair?.[b]).toMatchObject({ ok: true, readings: [{ blockId: b }] });
    db.identity.mockRejectedValueOnce(new Error("membership revoked"));
    await expect(readingsForBlockPairAction(input)).rejects.toThrow("membership revoked");
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });
});
