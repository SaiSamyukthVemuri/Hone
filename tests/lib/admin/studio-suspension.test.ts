import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { loadStudioSuspension, setStudioSuspension } from "@/lib/admin/studio-suspension";

// HON-83. The server-only command and loader behind the admin Suspend/Restore control.

const STUDIO = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REQ = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ACTOR = { userId: "11111111-1111-4111-8111-111111111111", email: "op@example.invalid" };

function rpcClient(response: { data: unknown; error: unknown }) {
  const calls: Array<[string, unknown]> = [];
  return { calls, client: { rpc: async (fn: string, args: unknown) => { calls.push([fn, args]); return response; } } };
}

describe("setStudioSuspension", () => {
  it("calls the one 0412 command with the actor, the reason and the request id", async () => {
    const { calls, client } = rpcClient({ data: [{ outcome: "suspended", suspended_at: "2026-12-05T10:00:00Z", event_id: "e1" }], error: null });
    const r = await setStudioSuspension(client, { studioId: STUDIO, action: "suspend", reason: "Unpaid invoice", requestId: REQ, actor: ACTOR });
    expect(calls).toEqual([["set_studio_suspension", {
      p_studio_id: STUDIO, p_action: "suspend", p_reason: "Unpaid invoice",
      p_actor_user_id: ACTOR.userId, p_actor_email: ACTOR.email, p_request_id: REQ,
    }]]);
    expect(r).toEqual({ kind: "ok", outcome: "suspended", suspendedAt: "2026-12-05T10:00:00Z" });
  });

  it("a database error or an unknown outcome is an error, never a success", async () => {
    expect((await setStudioSuspension(rpcClient({ data: null, error: { code: "PGRST202" } }).client, { studioId: STUDIO, action: "restore", reason: "Paid up", requestId: REQ, actor: ACTOR })).kind).toBe("error");
    expect((await setStudioSuspension(rpcClient({ data: [{ outcome: "weird" }], error: null }).client, { studioId: STUDIO, action: "restore", reason: "Paid up", requestId: REQ, actor: ACTOR })).kind).toBe("error");
    expect((await setStudioSuspension(rpcClient({ data: [], error: null }).client, { studioId: STUDIO, action: "restore", reason: "Paid up", requestId: REQ, actor: ACTOR })).kind).toBe("error");
  });
});

const filters: string[] = [];
function tableClient(tables: Record<string, { data: unknown; error: unknown }>) {
  return {
    from: (t: string) => {
      const res = tables[t] ?? { data: null, error: { code: "unexpected" } };
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
      q.in = (col: string, vals: string[]) => { filters.push(`${t}.${col} in ${vals.join(",")}`); return q; };
      q.maybeSingle = async () => res;
      q.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(res).then(ok, bad);
      return q;
    },
  };
}

describe("loadStudioSuspension", () => {
  it("before 0412 applies (no column, no table) the control reports itself unavailable, and the studio as active", async () => {
    const v = await loadStudioSuspension(tableClient({
      studios: { data: { id: STUDIO, name: "S" }, error: null },
      studio_lifecycle_events: { data: null, error: { code: "42P01" } },
    }), STUDIO);
    expect(v).toEqual({ kind: "unavailable" });
  });

  it("shows the state and the latest events, newest first, with reason, actor and time", async () => {
    const v = await loadStudioSuspension(tableClient({
      studios: { data: { id: STUDIO, name: "S", suspended_at: "2026-12-05T10:00:00Z" }, error: null },
      studio_lifecycle_events: { data: [
        { action: "suspended", reason: "Unpaid invoice", actor_email: "op@example.invalid", created_at: "2026-12-05T10:00:00Z" },
      ], error: null },
    }), STUDIO);
    expect(v).toEqual({
      kind: "ready",
      suspended: true,
      suspendedAt: "2026-12-05T10:00:00Z",
      events: [{ action: "suspended", reason: "Unpaid invoice", actorEmail: "op@example.invalid", createdAt: "2026-12-05T10:00:00Z" }],
    });
  });

  it("the history lists changes only: a recorded no-op request (already_*) is not shown as a suspension or restore", async () => {
    filters.length = 0;
    await loadStudioSuspension(tableClient({
      studios: { data: { id: STUDIO, name: "S", suspended_at: null }, error: null },
      studio_lifecycle_events: { data: [], error: null },
    }), STUDIO);
    expect(filters).toEqual(["studio_lifecycle_events.outcome in suspended,restored"]);
  });

  it("a failed read is an error, never 'active'", async () => {
    const v = await loadStudioSuspension(tableClient({ studios: { data: null, error: { code: "57014" } } }), STUDIO);
    expect(v).toEqual({ kind: "error" });
  });
});
