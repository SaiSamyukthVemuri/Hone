import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  readingsForBlockAction,
  readingsForBlockPairAction,
} from "@/app/(app)/clients/[id]/sessions/[sessionId]/machine-setup-actions";

const db = vi.hoisted(() => ({ identity: vi.fn(), from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: db.identity }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));

const id = (n: number) => `abcdef01-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [studioId, clientId, sessionId, a, b, machineA, machineB] = [1, 2, 3, 4, 5, 6, 7].map(id);
const input = { clientId, sessionId, blockIds: [a, b] as [string, string] };
const session = { id: sessionId, studio_id: studioId, client_id: clientId, deleted_at: null as string | null };
const machines = [machineA, machineB].map((machine, i) => ({
  id: machine, studio_id: studioId, machine_profile_id: "fixture", display_name: `Room ${i + 1}`, retired_at: null,
}));
const rows = (blockId: string) => ({
  data: [{ session_block_id: blockId, studio_machine_id: blockId === a ? machineA : machineB, value_numeric: blockId === a ? "13" : "29" }],
  error: null,
});

beforeEach(() => {
  vi.resetAllMocks();
  session.deleted_at = null;
  db.identity.mockResolvedValue({ studio: { id: studioId }, practitioner: { id: id(8) } });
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
