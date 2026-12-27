import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { lastVisitReadings } from "@/app/(app)/clients/[id]/sessions/[sessionId]/last-visit-readings";
import { IdentityRefusalError } from "@/lib/supabase/identity-refusal";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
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
const session = { id: sessionId, studio_id: studioId, client_id: clientId, record_status: "finalized", deleted_at: null as string | null };
const sourceBlocks = [a, b, id(9), id(10)].map((id) => ({ id, studio_id: studioId, session_id: sessionId, deleted_at: null as string | null }));
const liveBlocks = vi.fn();
const profile = { machine_profile_id: XCELL_PUR_PROFILE_ID, machine_mode_key: "multiplex" };
const machines = [machineA, machineB].map((machine, i) => ({
  id: machine, studio_id: studioId, machine_profile_id: profile.machine_profile_id, display_name: `Room ${i + 1}`, retired_at: null,
}));
const rows = (blockId: string, machineId = blockId === a ? machineA : machineB) => ({
  data: [{
    session_block_id: blockId, studio_machine_id: machineId, machine_profile_id: profile.machine_profile_id,
    machine_profile_version: 1, mode_key: profile.machine_mode_key, group_key: "g1", stage_key: "snap",
    field_key: "snap_count", native_unit: "count", decimals: 0, value_numeric: blockId === a ? "13" : "29",
    recorded_at: "2026-12-01T10:00:00Z",
  }],
  error: null,
});

beforeEach(() => {
  vi.resetAllMocks();
  Object.assign(session, { deleted_at: null, studio_id: studioId, client_id: clientId, record_status: "finalized" });
  for (const block of sourceBlocks) Object.assign(block, { deleted_at: null, session_id: sessionId });
  liveBlocks.mockImplementation((filters, excluded) => ({
    data: sourceBlocks.filter((block) => {
      const row: Record<string, unknown> = {
        ...block, "sessions.client_id": session.client_id, "sessions.deleted_at": session.deleted_at,
        "sessions.record_status": session.record_status,
      };
      return block.studio_id === session.studio_id &&
        Object.entries(filters).every(([key, value]) => Array.isArray(value) ? value.includes(row[key]) : row[key] === value)
        && Object.entries(excluded).every(([key, value]) => row[key] !== value);
    }),
    error: null,
  }));
  db.identity.mockResolvedValue(staff);
  db.from.mockImplementation((table: string) => {
    const filters: Record<string, unknown> = {};
    const excluded: Record<string, unknown> = {};
    const filter = (key: string, value: unknown) => {
      filters[key] = value;
      return query;
    };
    let inner = false;
    const query = {
      select: (columns: string) => {
        inner = columns.includes("sessions!inner(");
        return query;
      },
      eq: filter,
      neq: (key: string, value: unknown) => { excluded[key] = value; return query; },
      is: filter,
      in: filter,
      maybeSingle: async () => ({
        data: table === "sessions" && Object.entries(filters).every(([key, value]) => session[key as keyof typeof session] === value)
          ? { id: sessionId } : null,
      }),
      limit: async () => {
        if (table === "session_blocks") {
          if (!inner) return { data: sourceBlocks, error: null };
          return liveBlocks(filters, excluded);
        }
        return {
          data: table === "studio_machines" && filters.studio_id === studioId
            ? machines.filter((m) => (filters.id as string[]).includes(m.id)) : [],
        };
      },
    };
    return query;
  });
  db.rpc.mockImplementation(async (_name, args) => rows(args.p_block_id));
});

describe("Copy checks live eligibility even for a single historical reading", () => {
  const recorded = [a, b].map((blockId) => ({
    block: { ...profile, id: blockId, studio_machine_id: blockId === a ? machineA : machineB }, entries: [],
  }));

  it("rejects malformed or missing single IDs before reading any clinical data", async () => {
    const valid = { clientId, sessionId, blockId: b };
    for (const bad of [null, {}, { ...valid, blockId: [b] }, { ...valid, clientId: "" }, { ...valid, sessionId: sessionId + " " }]) {
      expect(await actions.readingsForCopyBlockAction(bad as typeof valid)).toEqual({ ok: false, refused: "unavailable" });
    }
    expect(db.from).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each([true, false])("rechecks the sibling after losing a completed pair reply (removed %s)", async (removed) => {
    if (removed) sourceBlocks[1].deleted_at = "2026-01-02";
    let delivered;
    const pair = vi.spyOn(actions, "readingsForBlockPairAction").mockImplementationOnce(async (args) => {
      delivered = await readingsForBlockPairAction(args);
      throw new Error("reply lost");
    });
    onTestFinished(() => pair.mockRestore());
    const { read, names } = await lastVisitReadings(clientId, sessionId, [a, b]);
    expect(delivered).toMatchObject({ [a]: { ok: true }, [b]: { ok: !removed } });
    expect(db.rpc.mock.calls.map(([, args]) => args.p_block_id)).toEqual([a, b, b]);
    expect(Object.keys(read)).toEqual(removed ? [] : [b]);
    expect(names).toEqual(removed ? {} : { [machineB]: "Room 2" });
    const choices = reuseSources(recorded, read, names);
    expect(choices.map((choice) => choice.unavailable)).toEqual([true, removed]);
    if (removed) expect(choices[1].machine).toMatchObject({ readings: [], unitName: null });
    expect(liveBlocks).toHaveBeenCalledTimes(2);
  });

  it.each(["late recovery", "continued loss", "denial after loss", "removed during loss"])(
    "isolates the sibling's final eligibility GET after a lost pair reply (%s)", async (outcome) => {
      vi.useFakeTimers();
      onTestFinished(() => { vi.useRealTimers(); });
      const c = id(9);
      let completed;
      const pair = vi.spyOn(actions, "readingsForBlockPairAction").mockImplementationOnce(async (args) => {
        completed = await readingsForBlockPairAction(args);
        throw new Error("reply lost");
      });
      onTestFinished(() => pair.mockRestore());
      db.rpc.mockImplementation(async (_name, args) => rows(args.p_block_id, args.p_block_id === b ? machineB : machineA));

      const recoveryAt = Date.now() + 6_000;
      let attempts = 0;
      const live = createClient("https://copy.example.test", "synthetic-key", {
        auth: { autoRefreshToken: false, persistSession: false },
        global: { fetch: async (url) => {
          const ids = new URL(String(url)).searchParams.get("id");
          if (ids === `in.(${a},${b})`) return Response.json([{ id: a }, { id: b }]);
          if (ids === `in.(${c})`) return Response.json([{ id: c }]);
          if (ids !== `in.(${b})`) return Response.json([], { status: 400 });
          attempts++;
          if (outcome === "denial after loss" && attempts === 2) return Response.json({ code: "42501" }, { status: 403 });
          if (outcome === "continued loss" || Date.now() < recoveryAt) throw new TypeError("fetch failed");
          return Response.json(outcome === "removed during loss" ? [] : [{ id: b }]);
        } },
      });
      const from = db.from.getMockImplementation()!;
      db.from.mockImplementation((table) => table === "session_blocks" ? live.from(table) : from(table));

      const pending = lastVisitReadings(clientId, sessionId, [a, b, c]);
      await vi.runAllTimersAsync();
      const { read, names } = await pending;
      const recovered = outcome === "late recovery";
      expect(completed).toMatchObject({ [a]: { ok: true }, [b]: { ok: true } });
      expect(Object.keys(read)).toEqual(recovered ? [b, c] : [c]);
      expect(names).toEqual(recovered ? { [machineB]: "Room 2", [machineA]: "Room 1" } : { [machineA]: "Room 1" });
      expect(attempts).toBe(outcome === "denial after loss" ? 2 : 4);
      expect(db.identity).toHaveBeenCalledTimes(3);
      expect(db.rpc.mock.calls.map(([, args]) => args.p_block_id)).toEqual([a, b, b, c]);
    },
  );

  it.each([[b], [a, id(9), b]].map((blocks) => ({ blocks })))(
    "withholds a removed last area and its label among $blocks without changing history", async ({ blocks }) => {
      db.rpc.mockImplementation(async (_name, args) => {
        if (args.p_block_id === b) sourceBlocks[1].deleted_at = "2026-01-02";
        return rows(args.p_block_id, args.p_block_id === b ? machineB : machineA);
      });
      const { read, names } = await lastVisitReadings(clientId, sessionId, blocks);
      expect(Object.keys(read)).toEqual(blocks.slice(0, -1));
      expect(names[machineB]).toBeUndefined();
      expect(db.rpc).toHaveBeenCalledTimes(blocks.length);
      expect(await readingsForBlockAction({ clientId, sessionId, blockId: b })).toMatchObject({
        ok: true, readings: [{ blockId: b }], unitNames: { [machineB]: "Room 2" },
      });
    },
  );

  it.each(["RLS denial", "error", "timeout"])("never downgrades a single after a live check %s", async (failure) => {
    if (failure === "RLS denial") liveBlocks.mockResolvedValueOnce({ data: [], error: null });
    if (failure === "error") liveBlocks.mockResolvedValueOnce({ data: sourceBlocks, error: { code: "42501" } });
    if (failure === "timeout") liveBlocks.mockRejectedValueOnce(new Error("timeout"));
    expect(await lastVisitReadings(clientId, sessionId, [b])).toEqual({ read: {}, names: {} });
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(liveBlocks).toHaveBeenCalledTimes(1);
    expect((await lastVisitReadings(clientId, sessionId, [b])).names).toEqual({ [machineB]: "Room 2" });
  });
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
  const single = vi.spyOn(actions, "readingsForCopyBlockAction");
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

describe("Copy last visit reauthorizes the single read after an interrupted second identity lookup", () => {
  const [c, d] = [id(9), id(10)];
  const blocks = [a, b, c, d];
  const machineFor = (blockId: string) => blockId === a || blockId === b ? machineA : machineB;
  const recorded = blocks.map((blockId) => ({
    block: { ...profile, id: blockId, studio_machine_id: machineFor(blockId) },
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
  it.each(["no-active-practitioner", "studio-choice-required", "studio-switched"] as const)(
    "treats a %s refusal as final even if a single would be authorized", async (kind) => {
      db.identity.mockRejectedValueOnce(new IdentityRefusalError(kind, "refused"));
      expect(await lastVisitReadings(clientId, sessionId, [a, b])).toEqual({ read: {}, names: {} });
      expect(db.identity).toHaveBeenCalledTimes(1);
      expect(db.from).not.toHaveBeenCalled();
      expect(db.rpc).not.toHaveBeenCalled();
    },
  );

  it("does not turn a refused pair into a single under a different identity", async () => {
    db.identity.mockResolvedValueOnce({ studio: { id: id(9) }, practitioner: { id: id(10) } });
    expect(await lastVisitReadings(clientId, sessionId, [a, b])).toEqual({ read: {}, names: {} });
    expect(db.identity).toHaveBeenCalledTimes(1);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("withholds both readings and labels if the source is deleted during a settings retry", async () => {
    const first = Promise.withResolvers<ReturnType<typeof rows>>();
    const retry = Promise.withResolvers<void>();
    db.rpc.mockReturnValueOnce(first.promise).mockImplementationOnce(async () => {
      session.deleted_at = "2026-01-02";
      return { data: null, error: { message: "connection lost" } };
    }).mockImplementationOnce(async () => {
      retry.resolve();
      return rows(b);
    });

    const pending = lastVisitReadings(clientId, sessionId, [a, b]);
    await retry.promise;
    first.resolve(rows(a));
    expect(await pending).toEqual({ read: {}, names: {} });
    expect(db.rpc.mock.calls.map(([, args]) => args.p_block_id)).toEqual([a, b, b]);
    expect(db.identity).toHaveBeenCalledTimes(1);
    expect(db.from.mock.calls.filter(([table]) => table === "studio_machines")).toHaveLength(2);
  });

  it.each(["RLS denial", "query error", "timeout", "void", "studio switch", "different client"])(
    "cannot recover withheld labels or readings via a single after a final %s", async (failure) => {
      db.rpc.mockImplementationOnce(async () => {
        if (failure === "RLS denial") liveBlocks.mockResolvedValueOnce({ data: [], error: null });
        if (failure === "query error") liveBlocks.mockResolvedValueOnce({ data: sourceBlocks, error: { code: "42501" } });
        if (failure === "timeout") liveBlocks.mockRejectedValueOnce(new Error("timeout"));
        if (failure === "void") session.record_status = "void";
        if (failure === "studio switch") session.studio_id = id(10);
        if (failure === "different client") session.client_id = id(10);
        return rows(a);
      });
      const result = await lastVisitReadings(clientId, sessionId, [a, b]);
      expect(result).toEqual({ read: {}, names: {} });
      expect(liveBlocks).toHaveBeenCalledTimes(1);
      expect(db.identity).toHaveBeenCalledTimes(1);
      expect(db.rpc).toHaveBeenCalledTimes(2);
    },
  );

  it("checks the remaining success after a sibling refusal and withholds its label on deletion", async () => {
    db.rpc.mockImplementationOnce(async () => {
      session.deleted_at = "2026-01-02";
      return { data: null, error: { code: "42501" } };
    });
    const result = await lastVisitReadings(clientId, sessionId, [a, b]);
    expect(result).toEqual({ read: {}, names: {} });
    expect(liveBlocks).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ id: [b], studio_id: studioId, session_id: sessionId }), expect.anything(),
    );
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

  it.each(["removed", "moved to another session"])("keeps a live sibling when one block was %s", async (change) => {
    db.rpc.mockImplementationOnce(async () => {
      if (change === "removed") sourceBlocks[0].deleted_at = "2026-01-02";
      else sourceBlocks[0].session_id = id(11);
      return rows(a);
    });
    const { read, names } = await lastVisitReadings(clientId, sessionId, [a, b]);
    expect(Object.keys(read)).toEqual([b]);
    expect(names).toEqual({ [machineB]: "Room 2" });
    expect(db.rpc).toHaveBeenCalledTimes(2);
  });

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
