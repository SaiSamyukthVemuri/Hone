import { beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({
  alerts: [] as Array<Record<string, unknown>>,
  persist: true,
  stored: new Set<string>(),
}));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlertDurably: async (a: Record<string, unknown>, opts?: { dedupeKey: string }) => {
    h.alerts.push(opts ? { ...a, dedupeKey: opts.dedupeKey } : a);
    if (!h.persist || !opts) return h.persist;
    if (h.stored.has(opts.dedupeKey)) return "duplicate";
    h.stored.add(opts.dedupeKey);
    return true;
  },
}));
const { sweepStuckFeeAttempts, STUCK_FEE_SWEEP_READ_FAILED_EVENT, STUCK_FEE_AFTER_MINUTES, STUCK_FEE_EVENT, STUCK_FEE_REASON_NO_PI, STUCK_FEE_REASON_PI_UNRECONCILED, STUCK_FEE_BATCH_LIMIT, STUCK_FEE_MAX_PAGES } = await import("@/lib/billing/stuck-fee-sweep");
type Call = { table: string; op: string; filters: Array<[string, unknown]> };
// Match the complete PostgREST continuation, including both halves of a timestamp tie.
function pageFilter(expr: string) {
  const match = /^and\(or\((.*)\),or\(updated_at\.gt\.([^,]+),and\(updated_at\.eq\.([^,]+),id\.gt\.([0-9a-f-]+)\)\)\)$/.exec(expr);
  if (!match) return { cutoff: expr, after: null };
  expect(match[2]).toBe(match[3]);
  return { cutoff: match[1], after: { updated_at: match[2], id: match[4] } };
}

function remaining<T extends { updated_at: string; id: string }>(rows: T[], expr: string) {
  const { after } = pageFilter(expr);
  return after ? rows.filter((r) =>
    r.updated_at > after.updated_at || (r.updated_at === after.updated_at && r.id > after.id),
  ) : rows;
}

function requestPage<T extends { updated_at: string; id: string }>(url: URL, rows: T[]) {
  expect(url.searchParams.get("offset")).toBe("0");
  expect(url.searchParams.get("limit")).toBe(String(STUCK_FEE_BATCH_LIMIT));
  expect(url.searchParams.get("order")).toBe("updated_at.asc,id.asc");
  expect(url.searchParams.getAll("or")).toHaveLength(1);
  const expr = url.searchParams.get("or")!.slice(1, -1);
  const cutoff = new Date(NOW.getTime() - STUCK_FEE_AFTER_MINUTES * 60_000).toISOString();
  expect(pageFilter(expr).cutoff).toBe(`claimed_at.lt.${cutoff},and(claimed_at.is.null,updated_at.lt.${cutoff})`);
  return remaining(rows, expr);
}

function fakeAdmin(opts: {
  attempts: unknown;
  attemptsError?: boolean;
  existingAlerts?: Array<{ attempt_id: string; reason: string }>;
  dedupeError?: boolean;
}) {
  const calls: Call[] = [];
  return {
    calls,
    admin: {
      from(table: string) {
        const filters: Array<[string, unknown]> = [];
        const call: Call = { table, op: "select", filters };
        calls.push(call);
        const q: Record<string, unknown> = {};
        const chain = (c: string) => (...a: unknown[]) => { filters.push([c, a]); return q; };
        for (const m of ["select", "in", "lt", "order", "or"]) q[m] = chain(m);
        q.eq = (c: string, v: unknown) => { filters.push([c, v]); return q; };
        q.limit = () => q;
        q.range = (from: number, to: number) => { filters.push(["range", [from, to]]); return q; };
        q.then = (resolve: (v: unknown) => unknown) => {
          if (table === "payment_charge_attempts") {
            if (opts.attemptsError) return resolve({ data: null, error: { code: "57014" } });
            const orArg = String((filters.find(([c]) => c === "or")?.[1] as unknown[] | undefined)?.[0] ?? "");
            const m = /^claimed_at\.lt\.([^,]+),and\(claimed_at\.is\.null,updated_at\.lt\.([^)]+)\)$/.exec(pageFilter(orArg).cutoff);
            const rows = (opts.attempts as Array<{ id: string; claimed_at?: string | null; updated_at: string }>) ?? [];
            const rg = (filters.find(([c]) => c === "range")?.[1] as [number, number] | undefined) ?? [0, rows.length];
            const slice = (xs: typeof rows) => remaining(xs, orArg).slice(rg[0], rg[1] + 1);
            if (!m || m[1] !== m[2]) return resolve({ data: slice(rows), error: null });
            const cutoff = m[1];
            return resolve({ data: slice(rows.filter((r) => (r.claimed_at ?? r.updated_at) < cutoff)), error: null });
          }
          if (opts.dedupeError) return resolve({ data: null, error: { code: "57014" } });
          const inFilters = filters.filter(([op]) => op === "in").map(([, args]) => args as [string, string[]]);
          const ids = new Set(inFilters.find(([c]) => c === "safe_details->>attempt_id")?.[1]);
          const reasons = new Set(inFilters.find(([c]) => c === "safe_details->>reason")?.[1]);
          const hit = (opts.existingAlerts ?? []).filter((a) => ids.has(a.attempt_id) && reasons.has(a.reason));
          return resolve({ data: hit, count: hit.length, error: null });
        };
        for (const m of ["insert", "update", "upsert", "delete"]) q[m] = () => { calls.push({ table, op: m, filters }); throw new Error(`WRITE ${m} on ${table}`); };
        return q;
      },
    },
  };
}
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const A2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const row = (id: string, pi: string | null, reason = "late_cancellation_fee") => ({
  id, studio_id: "11111111-1111-4111-8111-111111111111", client_id: "c1", appointment_id: "ap1", charge_reason: reason, stripe_payment_intent_id: pi, updated_at: "2026-11-15T10:00:00.000Z", claimed_at: "2026-11-15T10:00:00.000Z" as string | null,
});
const NOW = new Date("2026-11-15T12:00:00.000Z");
beforeEach(() => { h.alerts = []; h.persist = true; h.stored.clear(); });
describe("stuck fee sweep: finds and alerts", () => {
  it("asks only for manual-fee reasons in pending_stripe older than N minutes", async () => {
    const f = fakeAdmin({ attempts: [] });
    await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    const q = f.calls[0];
    expect(q.table).toBe("payment_charge_attempts");
    const get = (c: string) => q.filters.find(([k]) => k === c)?.[1];
    expect(JSON.stringify(get("in"))).toContain("no_show_fee");
    expect(JSON.stringify(get("in"))).toContain("late_cancellation_fee");
    expect(JSON.stringify(get("in"))).not.toContain("session_payment");
    expect(get("status")).toBe("pending_stripe");
    expect(String((get("or") as unknown[])[0])).toContain(new Date(NOW.getTime() - STUCK_FEE_AFTER_MINUTES * 60_000).toISOString());
  });
  it("raises ONE critical alert per attempt, with the right reason for each kind, and no PII", async () => {
    const f = fakeAdmin({ attempts: [row(A1, null), row(A2, "pi_123", "no_show_fee")] });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s).toMatchObject({ scanned: 2, stuck: 2, alerted: 2, already_alerted: 0, alert_failed: 0, read_failed: false });
    expect(h.alerts).toHaveLength(2);
    for (const a of h.alerts) {
      expect(a.severity).toBe("critical");
      expect(a.event).toBe(STUCK_FEE_EVENT);
    }
    expect((h.alerts[0].safeDetails as Record<string, unknown>).reason).toBe(STUCK_FEE_REASON_NO_PI);
    expect((h.alerts[1].safeDetails as Record<string, unknown>).reason).toBe(STUCK_FEE_REASON_PI_UNRECONCILED);
    expect((h.alerts[0].safeDetails as Record<string, unknown>).attempt_id).toBe(A1);
    expect(JSON.stringify(h.alerts)).not.toMatch(/client_secret|sk_|card|@/);
  });
  it("NEGATIVE: a clean scan alerts nothing", async () => {
    const s = await sweepStuckFeeAttempts({ admin: fakeAdmin({ attempts: [] }).admin, now: NOW });
    expect(s).toMatchObject({ scanned: 0, alerted: 0 });
    expect(h.alerts).toEqual([]);
  });
});
describe("stuck fee sweep: age is measured from the CLAIM, not from prepare or from the last write", () => {
  const claimed = (id: string, claimedAt: string | null, updatedAt: string) => ({ ...row(id, null), claimed_at: claimedAt, updated_at: updatedAt });
  it("an attempt prepared days ago but claimed 1 minute ago is NOT stuck (created_at is never consulted)", async () => {
    const f = fakeAdmin({ attempts: [claimed(A1, "2026-11-15T11:59:00.000Z", "2026-11-15T11:59:00.000Z")] });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s.scanned).toBe(0);
    expect(h.alerts).toEqual([]);
    expect(JSON.stringify(f.calls[0].filters)).not.toContain("created_at");
  });
  it("claimed 31 minutes ago is stuck even if a later write moved updated_at forward", async () => {
    const f = fakeAdmin({ attempts: [claimed(A1, "2026-11-15T11:29:00.000Z", "2026-11-15T11:58:00.000Z")] });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s.alerted).toBe(1);
    expect((h.alerts[0].safeDetails as Record<string, unknown>).pending_since_source).toBe("claimed_at");
  });
  it("an attempt claimed before 0352 (claimed_at NULL) falls back to updated_at", async () => {
    const f = fakeAdmin({ attempts: [claimed(A1, null, "2026-11-15T10:00:00.000Z"), claimed(A2, null, "2026-11-15T11:59:00.000Z")] });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s.alerted).toBe(1);
    expect((h.alerts[0].safeDetails as Record<string, unknown>).pending_since_source).toBe("updated_at");
  });
});
describe("stuck fee sweep: which states (requires_action is not an attempt status)", () => {
  it("the status CHECK has no requires_action, so a sent attempt can only be pending_stripe; no dead filter exists", () => {
    const m = readFileSync(join(process.cwd(), "supabase/migrations/0073_payment_charge_attempts.sql"), "utf8");
    const check = m.slice(m.indexOf("status text not null default 'ready'"), m.indexOf("client_payment_method_id uuid"));
    expect(check).toMatch(/'pending_stripe'/);
    expect(check).not.toMatch(/requires_action/);
    const src = readFileSync(join(process.cwd(), "lib/billing/stuck-fee-sweep.ts"), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    expect(src).not.toMatch(/requires_action/);
    const runner = readFileSync(join(process.cwd(), "lib/billing/session-payment-charge.ts"), "utf8");
    expect(runner).toMatch(/failureCode: "requires_action_canceled"/);
  });
});
describe("stuck fee sweep: the dedupe key survives the alert redactor", () => {
  it("attempt_id and reason are stored exactly as the dedupe query will look for them (real redactor, not a fake)", async () => {
    const { redactOpsAlertDetails } = await import("@/lib/ops/redact");
    const f = fakeAdmin({ attempts: [row(A1, null), row(A2, "pi_123", "no_show_fee")] });
    await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    for (const a of h.alerts) {
      const stored = redactOpsAlertDetails(a.safeDetails as Record<string, unknown>);
      expect(stored.attempt_id).toBe((a.safeDetails as Record<string, unknown>).attempt_id);
      expect(stored.reason).toBe((a.safeDetails as Record<string, unknown>).reason);
    }
  });
});
describe("stuck fee sweep: once per attempt (dedupe)", () => {
  it("an attempt already alerted for the same reason is not alerted again", async () => {
    const f = fakeAdmin({ attempts: [row(A1, null)], existingAlerts: [{ attempt_id: A1, reason: STUCK_FEE_REASON_NO_PI }] });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s).toMatchObject({ stuck: 1, alerted: 0, already_alerted: 1 });
    expect(h.alerts).toEqual([]);
  });
  it("running it twice in a row, with the first alert now on record, alerts exactly once", async () => {
    const existing: Array<{ attempt_id: string; reason: string }> = [];
    const f = () => fakeAdmin({ attempts: [row(A1, null)], existingAlerts: existing });
    await sweepStuckFeeAttempts({ admin: f().admin, now: NOW });
    existing.push({ attempt_id: A1, reason: STUCK_FEE_REASON_NO_PI });
    await sweepStuckFeeAttempts({ admin: f().admin, now: NOW });
    expect(h.alerts).toHaveLength(1);
  });
  it("a different reason for the same attempt (a PaymentIntent appeared) is a new alert; a different attempt is independent", async () => {
    const f = fakeAdmin({ attempts: [row(A1, "pi_1"), row(A2, null)], existingAlerts: [{ attempt_id: A1, reason: STUCK_FEE_REASON_NO_PI }] });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s.alerted).toBe(2);
  });
  it("uses the same durable key across overlapping sweeps, including the reason", async () => {
    const sweep = () => sweepStuckFeeAttempts({ admin: fakeAdmin({ attempts: [row(A1, null), row(A1, null)] }).admin, now: NOW });
    const results = await Promise.all([sweep(), sweep()]);
    expect(results.map((result) => result.alerted).sort()).toEqual([0, 1]);
    expect(results.map((result) => result.already_alerted).sort()).toEqual([1, 2]);
    await sweepStuckFeeAttempts({ admin: fakeAdmin({ attempts: [row(A1, "pi_1")] }).admin, now: NOW });
    expect(h.alerts.map((a) => a.dedupeKey)).toEqual([
      `${A1}:${STUCK_FEE_REASON_NO_PI}`, `${A1}:${STUCK_FEE_REASON_NO_PI}`, `${A1}:${STUCK_FEE_REASON_PI_UNRECONCILED}`,
    ]);
  });
  it.each(["complete", "failed"] as const)("follows a short server page of duplicate alerts, next page %s", async (result) => {
    const urls: URL[] = [];
    const admin = createClient("https://test.invalid", "synthetic", {
      global: { fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/payment_charge_attempts")) return Response.json(
          requestPage(url, [row(A1, null), row(A2, null)]),
        );
        urls.push(url);
        if (!url.searchParams.has("id")) {
          const alert = { attempt_id: A1, reason: STUCK_FEE_REASON_NO_PI };
          return Response.json([{ ...alert, id: "a" }, { ...alert, id: "b" }], { headers: { "Content-Range": "0-1/3" } });
        }
        if (result === "failed") return Response.json({ code: "57014" }, { status: 400 });
        return Response.json([{ id: "c", attempt_id: A2, reason: STUCK_FEE_REASON_NO_PI }], { headers: { "Content-Range": "0-0/1" } });
      } },
    });
    const summary = await sweepStuckFeeAttempts({ admin, now: NOW });
    expect(urls).toHaveLength(2);
    expect(urls[0].searchParams.get("select")).toBe("id,attempt_id:safe_details->>attempt_id,reason:safe_details->>reason");
    expect(urls[0].searchParams.get("event")).toBe(`eq.${STUCK_FEE_EVENT}`);
    expect(urls[0].searchParams.get("safe_details->>attempt_id")).toBe(`in.(${A1},${A2})`);
    expect(urls[1].searchParams.get("id")).toBe("gt.b");
    expect(summary).toMatchObject(result === "failed" ? { alert_failed: 2 } : { already_alerted: 2, alert_failed: 0 });
    expect(h.alerts).toEqual([]);
  });
  it("an unreadable dedupe check stays silent for that attempt (no spam) and is counted", async () => {
    const f = fakeAdmin({ attempts: [row(A1, null)], dedupeError: true });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(h.alerts).toEqual([]);
    expect(s.alert_failed).toBe(1);
  });
  it("an alert that could not be persisted is counted, so the next run tries again (nothing was recorded)", async () => {
    h.persist = false;
    const s = await sweepStuckFeeAttempts({ admin: fakeAdmin({ attempts: [row(A1, null)] }).admin, now: NOW });
    expect(s).toMatchObject({ alerted: 0, alert_failed: 1 });
  });
  it("an unreadable attempts query reports read_failed and raises ONE critical alert about the sweep itself (never silent)", async () => {
    const s = await sweepStuckFeeAttempts({ admin: fakeAdmin({ attempts: null, attemptsError: true }).admin, now: NOW });
    expect(s.read_failed).toBe(true);
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ severity: "critical", event: STUCK_FEE_SWEEP_READ_FAILED_EVENT });
  });
});
describe("stuck fee sweep: a full page of already-alerted rows does not hide a newer stuck attempt", () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const old = (n: number) => ({ ...row(id(n), "pi_x"), updated_at: "2026-11-15T09:00:00.000Z", claimed_at: "2026-11-15T09:00:00.000Z" });
  it("pages past 200 rows that already alerted and alerts the new one behind them", async () => {
    const already = Array.from({ length: 200 }, (_, i) => old(i + 1));
    const fresh = { ...row(id(999), null), updated_at: "2026-11-15T11:00:00.000Z", claimed_at: "2026-11-15T11:00:00.000Z" };
    const f = fakeAdmin({
      attempts: [...already, fresh],
      existingAlerts: already.map((r) => ({ attempt_id: r.id, reason: STUCK_FEE_REASON_PI_UNRECONCILED })),
    });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s).toMatchObject({ scanned: 201, already_alerted: 200, alerted: 1, truncated: false });
    expect(f.calls.filter((call) => call.table === "ops_alerts")).toHaveLength(3);
    expect(h.alerts).toHaveLength(1);
    expect((h.alerts[0].safeDetails as Record<string, unknown>).attempt_id).toBe(id(999));
  });
  it.each([1, 100])("reads past a server cap of %i attempts without skipping the next row", async (cap) => {
    const rows = Array.from({ length: cap * 2 + 1 }, (_, i) => old(i + 1));
    const seen: number[] = [];
    const admin = createClient("https://test.invalid", "synthetic", {
      global: { fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/ops_alerts")) {
          return Response.json([], { headers: { "Content-Range": "*/0" } });
        }
        const pending = requestPage(url, rows);
        seen.push(rows.length - pending.length);
        return Response.json(pending.slice(0, cap));
      } },
    });
    const result = await sweepStuckFeeAttempts({ admin, now: NOW });
    expect(result).toMatchObject({ scanned: rows.length, alerted: rows.length, truncated: false, alert_failed: 0 });
    expect(seen).toEqual([0, cap, 2 * cap, rows.length]);
    expect(h.alerts.map((a) => (a.safeDetails as { attempt_id: string }).attempt_id)).toEqual(rows.map((r) => r.id));
  });
  it.each([1, 2, 200])("keeps all later pending attempts if %i earlier ones leave the result", async (exits) => {
    const rows = Array.from({ length: 201 }, (_, i) => old(i + 1));
    let calls = 0;
    const admin = createClient("https://test.invalid", "synthetic", {
      global: { fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/ops_alerts")) {
          return Response.json([], { headers: { "Content-Range": "*/0" } });
        }
        const pending = calls++ === 0 ? rows : rows.slice(exits);
        return Response.json(requestPage(url, pending).slice(0, 200));
      } },
    });
    const result = await sweepStuckFeeAttempts({ admin, now: NOW });
    expect(result).toMatchObject({ scanned: 201, alerted: 201, truncated: false, read_failed: false });
    expect(calls).toBe(3);
    expect(h.alerts.map((a) => (a.safeDetails as { attempt_id: string }).attempt_id)).toEqual(rows.map((r) => r.id));
  });
  it("uses the database microseconds before comparing UUIDs", async () => {
    const rows = [
      { ...old(3), updated_at: "2026-11-15T10:00:00.123454+00:00" },
      { ...old(1), updated_at: "2026-11-15T10:00:00.123455+00:00" },
      { ...old(2), updated_at: "2026-11-15T10:00:00.123455+00:00" },
    ];
    const admin = createClient("https://test.invalid", "synthetic", {
      global: { fetch: async (input) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/ops_alerts")) {
          return Response.json([], { headers: { "Content-Range": "*/0" } });
        }
        return Response.json(requestPage(url, rows).slice(0, 1));
      } },
    });
    const result = await sweepStuckFeeAttempts({ admin, now: NOW });
    expect(result).toMatchObject({ scanned: 3, alerted: 3, truncated: false, read_failed: false });
    expect(h.alerts.map((a) => (a.safeDetails as { attempt_id: string }).attempt_id)).toEqual(rows.map((r) => r.id));
  });
  it.each(["id", "updated_at", "stalled"])("reports a failed read for a broken cursor (%s)", async (field) => {
    const first = old(1);
    let calls = 0;
    const admin = createClient("https://test.invalid", "synthetic", {
      global: { fetch: async () => {
        calls++;
        return Response.json([field === "stalled" ? first : { ...first, [field]: "unknown" }]);
      } },
    });
    const result = await sweepStuckFeeAttempts({ admin, now: NOW });
    expect(result).toMatchObject({ read_failed: true, alerted: 0, scanned: 0 });
    expect(calls).toBe(field === "stalled" ? 2 : 1);
    expect(h.alerts).toEqual([expect.objectContaining({ event: STUCK_FEE_SWEEP_READ_FAILED_EVENT })]);
  });
  it.each([999, 1000, 1001, 1999, 2000])("reports the boundary accurately for %i attempts", async (n) => {
    const cap = n <= 1001 ? 100 : 200;
    const rows = Array.from({ length: n }, (_, i) => old(i + 1));
    const totals: number[] = [];
    const admin = createClient("https://test.invalid", "synthetic", {
      global: { fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith("/ops_alerts")) {
          return Response.json([], { headers: { "Content-Range": "*/0" } });
        }
        const pending = requestPage(url, rows);
        const data = pending.slice(0, cap);
        const headers = new Headers();
        if (new Headers(init?.headers).get("prefer")?.includes("count=exact")) {
          totals.push(n - pending.length);
          headers.set("Content-Range", "0-" + (data.length - 1) + "/" + pending.length);
        }
        return Response.json(data, { headers });
      } },
    });
    const result = await sweepStuckFeeAttempts({ admin, now: NOW });
    expect(totals).toEqual([9 * cap]);
    expect(result).toMatchObject({
      scanned: Math.min(10 * cap, n), alerted: Math.min(10 * cap, n),
      truncated: n > 10 * cap || n === 2000, alert_failed: 0,
    });
  });
  it("hitting the page cap is reported as truncated, never silent", async () => {
    const many = Array.from({ length: STUCK_FEE_BATCH_LIMIT * STUCK_FEE_MAX_PAGES }, (_, i) => old(i + 1));
    const f = fakeAdmin({ attempts: many, existingAlerts: many.map((r) => ({ attempt_id: r.id, reason: STUCK_FEE_REASON_PI_UNRECONCILED })) });
    const s = await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(s.truncated).toBe(true);
    expect(s.scanned).toBe(STUCK_FEE_BATCH_LIMIT * STUCK_FEE_MAX_PAGES);
    expect(f.calls.filter((call) => call.table === "ops_alerts")).toHaveLength(25);
  });
});
describe("stuck fee sweep: writes NOTHING itself", () => {
  it("across every case the fake saw only selects: no insert, update, upsert or delete on any table", async () => {
    const f = fakeAdmin({ attempts: [row(A1, null), row(A2, "pi_9")] });
    await sweepStuckFeeAttempts({ admin: f.admin, now: NOW });
    expect(f.calls.every((c) => c.op === "select")).toBe(true);
    expect(f.calls.map((c) => c.table)).toEqual(["payment_charge_attempts", "payment_charge_attempts", "ops_alerts"]);
    expect(f.calls[0].filters).toContainEqual(["range", [0, STUCK_FEE_BATCH_LIMIT - 1]]);
    expect(f.calls[1].filters).toContainEqual(["range", [0, STUCK_FEE_BATCH_LIMIT - 1]]);
    expect(f.calls[1].filters).toContainEqual(["or", [expect.stringContaining(`id.gt.${A2}`)]]);
    expect(f.calls[1].filters).toContainEqual(["or", [expect.stringContaining("updated_at.gt.2026-11-15T10:00:00.000Z")]]);
    expect(f.calls[2].filters).toContainEqual(["in", ["safe_details->>attempt_id", [A1, A2]]]);
  });
  it("source: no write verbs, no Stripe, no charge or refund module", () => {
    const src = readFileSync(join(process.cwd(), "lib/billing/stuck-fee-sweep.ts"), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
    expect(src).not.toMatch(/\.(insert|update|upsert|delete)\(|\.rpc\(/);
    expect(src).not.toMatch(/@\/lib\/stripe|session-payment-charge|payment-refund|getStripe|paymentIntents|refunds\./);
    expect(src).toMatch(/recordOpsAlertDurably/);
  });
});
describe("the cron route", () => {
  it("is CRON_SECRET-guarded and registered in vercel.json", () => {
    const route = readFileSync(join(process.cwd(), "app/api/cron/stuck-fee-sweep/route.ts"), "utf8");
    expect(route).toMatch(/isAuthorizedCronRequest\(req\)/);
    const cfg = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8"));
    expect(cfg.crons.map((c: { path: string }) => c.path)).toContain("/api/cron/stuck-fee-sweep");
  });
});
describe("the cron route refuses without the secret", () => {
  it("401 and no sweep without or with a wrong bearer", async () => {
    vi.resetModules();
    const sweep = vi.fn();
    vi.doMock("@/lib/billing/stuck-fee-sweep", () => ({ sweepStuckFeeAttempts: sweep }));
    vi.doMock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
    const fees = vi.fn(async () => ({ checked: 0, settled: 0, waiting: 0, review: 0, failed: 0 }));
    vi.doMock("@/lib/billing/platform-fee-settlement", () => ({ checkPlatformFees: fees, checkLostDisputes: fees }));
    process.env.CRON_SECRET = "synthetic-secret";
    const { GET } = await import("@/app/api/cron/stuck-fee-sweep/route");
    expect((await GET(new Request("https://x.test/a"))).status).toBe(401);
    expect((await GET(new Request("https://x.test/a", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
    expect(sweep).not.toHaveBeenCalled();
    expect(fees).not.toHaveBeenCalled();
    sweep.mockResolvedValue({ scanned: 0, stuck: 0, alerted: 0, already_alerted: 0, alert_failed: 0, read_failed: false });
    expect((await GET(new Request("https://x.test/a", { headers: { authorization: "Bearer synthetic-secret" } }))).status).toBe(200);
    delete process.env.CRON_SECRET;
  });
});
