import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { readLastVisits, type LastVisitSupabase, formatStudioDate, LAST_VISIT_DEFINITION, RECENT_WINDOW_DAYS } from "@/lib/clients/last-visit";
import { readCurrentIntake, readDirectoryClients, readNextAppointments, DIRECTORY_CLIENT_COLUMNS } from "@/lib/clients/directory-read";
type Call = { table: string; cols: string; ops: Array<[string, unknown[]]> };
type Script = (call: Call, block: number) => { data: unknown; error: unknown };
function fake(script: Script) {
  const calls: Call[] = [];
  const supabase = {
    from(table: string) {
      return {
        select(cols: string) {
          const call: Call = { table, cols, ops: [] };
          calls.push(call);
          const q: Record<string, unknown> = {};
          for (const m of ["eq", "neq", "lte", "gte", "lt", "gt", "is", "not", "in", "order"])
            q[m] = (...a: unknown[]) => { call.ops.push([m, a]); return q; };
          q.range = async (a: number, b: number) => { call.ops.push(["range", [a, b]]); return script(call, Math.floor(a / 1000)); };
          return q;
        },
      };
    },
  };
  return { supabase: supabase as never, calls };
}
describe("page last visits (R2, K2, K4)", () => {
  const now = "2030-06-01T00:00:00Z";
  const cutoff = "2029-06-01T00:00:00.000Z";
  const empty = { id: "c", session: [], appointment: [] };
  const recent = { ...empty, id: "a", session: [{ started_at: now }] };
  function visits(...responses: unknown[]) {
    const calls: URL[] = [];
    const db = createClient("https://example.invalid", "synthetic", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        fetch: async (url) => {
          calls.push(new URL(String(url)));
          const body = responses.shift();
          return body instanceof Response ? body : Response.json(body ?? null);
        },
      },
    });
    return { calls, read: (ids: string[]) => readLastVisits(db as unknown as LastVisitSupabase, "s", ids, now) };
  }

  it("takes the later start across sources, then reads older history only for clients missing both", async () => {
    const old = "2025-01-01T00:00:00+00:00";
    const { calls, read } = visits([
      { ...recent, appointment: [{ starts_at: cutoff }] },
      { ...empty, id: "b", appointment: [{ starts_at: cutoff }] },
      empty,
      { ...empty, id: "d" },
    ], [empty, { ...empty, id: "d", session: [{ started_at: "2024-01-01T00:00:00Z" }], appointment: [{ starts_at: old }] }]);
    expect(await read(["a", "b", "c", "a", "d"])).toEqual({
      ok: true, value: new Map([["a", now], ["b", cutoff], ["d", old]]),
    });
    expect(LAST_VISIT_DEFINITION).toMatch(/session/);
    expect(LAST_VISIT_DEFINITION).toMatch(/completed appointment/);
    expect(RECENT_WINDOW_DAYS).toBe(365);
    expect(calls.map(c => c.searchParams.get("id"))).toEqual(["in.(a,b,c,d)", "in.(c,d)"]);
    for (const [i, { pathname, searchParams: p }] of calls.entries()) {
      expect(pathname).toBe("/rest/v1/clients");
      expect(p.get("select")).toBe("id,session:sessions!sessions_client_same_studio_fk(started_at),appointment:appointments!appointments_client_same_studio_fk(starts_at)");
      expect(p.get("studio_id")).toBe("eq.s");
      expect(p.get("session.deleted_at")).toBe("is.null");
      expect(p.get("session.record_status")).toBe("neq.void");
      expect(p.get("appointment.status")).toBe("eq.completed");
      for (const [alias, column] of [["session", "started_at"], ["appointment", "starts_at"]]) {
        expect(p.get(`${alias}.studio_id`)).toBe("eq.s");
        expect(p.getAll(`${alias}.${column}`)).toEqual([`lte.${now}`, `${i ? "lt" : "gte"}.${cutoff}`]);
        expect(p.get(`${alias}.order`)).toBe(`${column}.desc,id.asc`);
        expect(p.get(`${alias}.limit`)).toBe("1");
      }
    }
  });

  it("skips older history when all clients have a recent visit and skips both reads without IDs", async () => {
    const { calls, read } = visits([recent]);
    expect(await read([])).toEqual({ ok: true, value: new Map() });
    expect(calls).toHaveLength(0);
    expect(await read(["a"])).toEqual({ ok: true, value: new Map([["a", now]]) });
    expect(calls).toHaveLength(1);
  });

  it("rejects incomplete or malformed results instead of showing a partial map or no visit", async () => {
    for (const data of [
      null, {}, [null, empty], [recent], [recent, recent], [recent, empty, empty], [recent, { ...empty, id: "x" }],
      [recent, { id: "c", session: [] }], [recent, { ...empty, session: null }],
      [recent, { ...empty, session: [null] }], [recent, { ...empty, appointment: [{}] }],
      [recent, { ...empty, session: [{ started_at: "invalid" }] }],
      [recent, { ...empty, appointment: [{ starts_at: "2030" }] }],
      [recent, { ...empty, session: [{ started_at: "2030-06-02T00:00:00Z" }] }],
      [recent, { ...empty, appointment: [{ starts_at: "2020-06-02T00:00:00Z" }] }],
      [recent, { ...empty, appointment: [{ starts_at: now }, { starts_at: now }] }],
      new Response("failed", { status: 400 }),
    ]) {
      const { calls, read } = visits(data);
      expect(await read(["a", "c"])).toEqual({ ok: false });
      expect(calls).toHaveLength(1);
    }
  });

  it("discards even the recent results on a failed or incomplete older read", async () => {
    for (const older of [
      new Response("failed", { status: 400 }), [], [empty, empty], [{ ...empty, appointment: null }],
      [{ ...empty, session: [{ started_at: cutoff }] }],
    ]) {
      const { calls, read } = visits([recent, empty], older);
      expect(await read(["a", "c"])).toEqual({ ok: false });
      expect(calls).toHaveLength(2);
    }
  });
});
describe("directory reads", () => {
  it.each([49_000, 49_001, 50_000, 50_001])("clients: all %i are read, each once", async (total) => {
    const id = (n: number) => String(n).padStart(6, "0");
    const { supabase } = fake((c) => {
      const after = c.ops.find(([m]) => m === "gt")?.[1][1];
      const from = after === undefined ? 0 : Number(after) + 1;
      return { data: Array.from({ length: Math.min(1000, total - from) }, (_, i) => ({ id: id(from + i) })), error: null };
    });
    const rows = await readDirectoryClients(supabase, "s", false);
    expect(rows).toHaveLength(total);
    expect(new Set(rows.map((r) => r.id)).size).toBe(total);
  });
  it("clients: explicit columns, fixed error message with no values in it (S6)", async () => {
    expect(DIRECTORY_CLIENT_COLUMNS).toBe("id, name, pronouns, email, phone, archived_at");
    const { supabase, calls } = fake((c) => ({ data: c.ops.some(([m]) => m === "gt") ? [] : [{ id: "1", name: "N" }], error: null }));
    expect(await readDirectoryClients(supabase, "s", false)).toEqual([{ id: "1", name: "N" }]);
    expect(calls[0].cols).toContain(DIRECTORY_CLIENT_COLUMNS);
    expect(calls[0].cols).not.toContain("*");
    const failing = fake(() => ({ data: null, error: { code: "XX", message: "secret@example.test +1 555 0100" } }));
    await expect(readDirectoryClients(failing.supabase, "s", false)).rejects.toThrow(/^Failed to load clients$/);
    await expect(readDirectoryClients(failing.supabase, "s", true)).rejects.toThrow(/^Failed to load archived clients$/);
  });
  it("next appointments: earliest confirmed future start per client; failure is null, not empty", async () => {
    const ok = fake(() => ({ data: [{ client_id: "a", starts_at: "2031-01-01T00:00:00Z" }, { client_id: "a", starts_at: "2030-07-01T00:00:00Z" }], error: null }));
    expect(await readNextAppointments(ok.supabase, "s", "2030-06-01T00:00:00Z")).toEqual(new Map([["a", "2030-07-01T00:00:00Z"]]));
    expect(ok.calls[0].ops).toEqual(expect.arrayContaining([["eq", ["status", "confirmed"]], ["gt", ["starts_at", "2030-06-01T00:00:00Z"]]]));
    expect(await readNextAppointments(fake(() => ({ data: null, error: { message: "x" } })).supabase, "s", "n")).toBeNull();
  });
  it("intake: the newest non-deleted form decides (canonical rule); failure is null", async () => {
    const rows = [
      { client_id: "a", status: "reviewed", created_at: "2030-03-01T00:00:00Z" },
      { client_id: "a", status: "submitted", created_at: "2030-01-01T00:00:00Z" },
      { client_id: "b", status: "submitted", created_at: "2030-01-01T00:00:00Z" },
    ];
    const ok = fake(() => ({ data: rows, error: null, count: rows.length }));
    expect(await readCurrentIntake(ok.supabase, "s")).toEqual(new Map([["a", "reviewed"], ["b", "submitted"]]));
    expect(ok.calls[0].cols).toBe("client_id, status, created_at");
    expect(ok.calls[0].ops).toEqual(expect.arrayContaining([["is", ["deleted_at", null]]]));
    expect(await readCurrentIntake(fake(() => ({ data: null, error: { message: "x" } })).supabase, "s")).toBeNull();
  });
});
describe("bounded reads (Insurance K1, K2)", () => {
  const NOW = "2030-06-01T00:00:00Z";
  const ops = (c: Call) => c.ops.map(([m, a]) => `${m}:${(a as unknown[]).join(",")}`);
  it("scoped next-appointment and intake reads are limited to the page's clients, and end on id order", async () => {
    const next = fake(() => ({ data: [], error: null }));
    await readNextAppointments(next.supabase, "s", NOW, ["a", "b"]);
    expect(ops(next.calls[0])).toContain("in:client_id,a,b");
    expect(next.calls[0].ops.filter(([m]) => m === "order").map(([, a]) => (a as unknown[])[0])).toEqual(["id"]);
    const intake = fake(() => ({ data: [], error: null }));
    await readCurrentIntake(intake.supabase, "s", ["a"]);
    expect(ops(intake.calls[0])).toContain("in:client_id,a");
    expect(intake.calls[0].ops.filter(([m]) => m === "order").map(([, a]) => (a as unknown[])[0])).toEqual(["created_at", "id"]);
    const whole = fake(() => ({ data: [], error: null }));
    await readCurrentIntake(whole.supabase, "s");
    expect(whole.calls[0].ops.some(([m]) => m === "in")).toBe(false);
    const none = fake(() => ({ data: [], error: null }));
    expect(await readNextAppointments(none.supabase, "s", NOW, [])).toEqual(new Map());
    expect(await readCurrentIntake(none.supabase, "s", [])).toEqual(new Map());
    expect(none.calls).toHaveLength(0);
  });
});
describe("last visit date is the studio's date, formatted on the server (K3)", () => {
  it("the same instant is a different day in different studio timezones", () => {
    const iso = "2030-03-02T03:30:00Z";
    expect(formatStudioDate(iso, "America/Los_Angeles")).toBe("Mar 1, 2030");
    expect(formatStudioDate(iso, "Pacific/Auckland")).toBe("Mar 2, 2030");
    expect(formatStudioDate("not a date", "UTC")).toBe("");
    expect(formatStudioDate(iso, "Not/AZone")).toBe("Mar 2, 2030");
  });
});
