import { readFileSync } from "node:fs";
import { join } from "node:path";
import { replayPair } from "@/tests/helpers/replay";
import { GET } from "@/app/api/cron/waitlist-decline-owner-email/route";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { IdempotentEmailTransport } from "@/lib/email/new-client-waitlist-send";
vi.mock("server-only", () => ({}));
const cron = vi.hoisted(() => ({ admin: vi.fn(), transport: vi.fn(), retention: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: cron.admin }));
vi.mock("@/lib/waitlist/retention-run", () => ({ runRetentionForCron: cron.retention }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.example.test" }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "test@example.invalid", getResendTransport: cron.transport }));
const status = vi.hoisted(() => vi.fn());
vi.mock("@/lib/waitlist/followups-owner", () => ({ readFollowUpStatuses: status }));
import { dispatchDeclineOwnerEmail, getDeclineEmailStatus } from "@/lib/waitlist/decline-owner-email";
import { declineOwnerEmailRowEligible } from "@/lib/waitlist/decline-owner-email-gate";
import { DECLINE_OWNER_EMAIL_FAILED_NOTICE_CAP, DECLINE_OWNER_EMAIL_FAILED_NOTICE_DAYS, DECLINE_OWNER_EMAIL_FAILED_NOTICE_MAX_PAGES, DECLINE_OWNER_EMAIL_FAILED_NOTICE_PAGE_ROWS, DECLINE_OWNER_EMAIL_MAX_ATTEMPTS, DECLINE_OWNER_EMAIL_RETRY_WINDOW_HOURS } from "@/lib/waitlist/decline-owner-email-gate";
import { buildWaitlistDeclineOwnerEmail, WAITLIST_DECLINE_OWNER_BODY, WAITLIST_DECLINE_OWNER_SUBJECT } from "@/lib/email/templates/waitlist-decline-owner";
const STUDIO = "11111111-1111-4111-8111-111111111111";
const INV = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-11-09T12:00:00.000Z");
const SINCE = "2026-11-09T00:00:00.000Z";
type Out = { id: string; studio_id: string; invitation_id: string; recipient_practitioner_id: string; status: string; attempt_count: number; claimed_at: string | null; created_at: string; last_error_code?: string | null; provider_message_id?: string | null; sent_at?: string | null };
type Prac = { id: string; studio_id: string; role: string; active: boolean; user_id: string | null };
type AuthUser = { email: string | null; email_confirmed_at: string | null };
function world() {
  const outbox: Out[] = [];
  const pracs = new Map<string, Prac>();
  const users = new Map<string, AuthUser>();
  const writes: Array<Record<string, unknown>> = [];
  const sends: Array<{ to: string; subject: string; text: string; html: string; key: string }> = [];
  function table(name: string) {
    const f: Array<(r: Record<string, unknown>) => boolean> = [];
    let patch: Record<string, unknown> | null = null;
    let limit = Infinity;
    let orderCol: string | null = null;
    const q: Record<string, unknown> = {};
    const rows = () => (name === "practitioners" ? [...pracs.values()] : outbox) as unknown as Array<Record<string, unknown>>;
    const run = () => {
      const hit = rows().filter((r) => f.every((p) => p(r)));
      if (orderCol) hit.sort((a, b) => String(a[orderCol as string]).localeCompare(String(b[orderCol as string])));
      if (patch) {
        writes.push(patch);
        for (const r of hit) Object.assign(r, patch);
      }
      return hit.slice(0, limit).map((r) => ({ ...r }));
    };
    q.select = () => q;
    q.update = (p: Record<string, unknown>) => { patch = p; return q; };
    q.eq = (c: string, v: unknown) => { f.push((r) => r[c] === v); return q; };
    q.is = (c: string, v: unknown) => { f.push((r) => r[c] === v); return q; };
    const cmp = (a: unknown, b: unknown): number | null => {
      if (a === null || a === undefined) return null;
      if (typeof a === "number" && typeof b === "number") return a - b;
      return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
    };
    q.gte = (c: string, v: unknown) => { f.push((r) => { const d = cmp(r[c], v); return d !== null && d >= 0; }); return q; };
    q.lt = (c: string, v: unknown) => { f.push((r) => { const d = cmp(r[c], v); return d !== null && d < 0; }); return q; };
    q.or = (expr: string) => {
      const stale = /claimed_at\.lt\.([^)]+)\)/.exec(expr)?.[1] ?? "";
      f.push((r) => r.status === "held" || r.status === "failed" || (r.status === "sending" && !!r.claimed_at && String(r.claimed_at) < stale));
      return q;
    };
    q.order = (c: string) => { orderCol = c; return q; };
    q.gt = (c: string, v: unknown) => { f.push((r) => { const d = cmp(r[c], v); return d !== null && d > 0; }); return q; };
    q.limit = (n: number) => { limit = n; return q; };
    q.maybeSingle = async () => ({ data: run()[0] ?? null, error: null });
    q.then = (res: (v: unknown) => unknown) => {
      const data = run();
      return Promise.resolve({ data, error: null, count: data.length }).then(res);
    };
    return q;
  }
  const admin = {
    from: (n: string) => table(n),
    auth: {
      admin: {
        getUserById: async (id: string) => {
          const u = users.get(id);
          return u ? { data: { user: u }, error: null } : { data: { user: null }, error: { message: "x" } };
        },
      },
    },
  } as unknown as SupabaseClient;
  let mode: "accept" | "reject" | "ambiguous" | "conflict" = "accept";
  const transport: IdempotentEmailTransport = {
    emails: {
      send: async (payload, options) => {
        sends.push({ to: payload.to, subject: payload.subject, text: payload.text, html: payload.html, key: options?.idempotencyKey ?? "" });
        if (mode === "reject") return { data: null, error: { name: "validation_error", message: "synthetic" } };
        if (mode === "conflict") return { data: null, error: { name: "invalid_idempotent_request", message: "synthetic" } };
        if (mode === "ambiguous") return { data: null, error: { name: "concurrent_idempotent_requests" } };
        return { data: { id: `msg-${sends.length}` }, error: null };
      },
    },
  };
  let n = 0;
  function owner(opts: { confirmed?: boolean; role?: string; active?: boolean; studio?: string; status?: string; created?: string } = {}) {
    n += 1;
    const pid = `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const uid = `bbbbbbbb-0000-4000-8000-${String(n).padStart(12, "0")}`;
    pracs.set(pid, { id: pid, studio_id: opts.studio ?? STUDIO, role: opts.role ?? "owner", active: opts.active ?? true, user_id: uid });
    users.set(uid, { email: `owner${n}@example.test`, email_confirmed_at: opts.confirmed === false ? null : "2026-01-01T00:00:00Z" });
    outbox.push({ id: `cccccccc-0000-4000-8000-${String(n).padStart(12, "0")}`, studio_id: STUDIO, invitation_id: INV, recipient_practitioner_id: pid, status: opts.status ?? "held", attempt_count: 0, claimed_at: null, created_at: opts.created ?? "2026-11-09T11:00:00.000Z" });
    return { pid, uid, row: outbox[outbox.length - 1] };
  }
  const run = (scope: { invitationId?: string } = {}) =>
    dispatchDeclineOwnerEmail({ admin, transport, now: () => NOW, appOrigin: () => "https://hone.example.test" }, scope);
  return { admin, transport, outbox, pracs, users, sends, writes, owner, run, setMode: (m: typeof mode) => { mode = m; } };
}
const ON = () => { process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED = "true"; process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE = SINCE; };
beforeEach(ON);
afterEach(() => { delete process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED; delete process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE; vi.restoreAllMocks(); });
describe("activation", () => {
  it.each([[undefined], ["TRUE"], ["1"], ["yes"], [" true"], [""]])("flag value %j sends nothing", async (v) => {
    if (v === undefined) delete process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED; else process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED = v;
    const w = world(); w.owner();
    expect(await w.run()).toEqual({ sent: 0, failed: 0, cancelled: 0, skipped: 0, remaining: 0 });
    expect(w.sends).toHaveLength(0);
    expect(w.outbox[0].status).toBe("held");
  });
  it.each([[undefined], [""], ["yesterday"], ["2026-13-45T00:00:00Z"]])("a missing or malformed SINCE %j sends nothing", async (v) => {
    if (v === undefined) delete process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE; else process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE = v;
    const w = world(); w.owner();
    await w.run();
    expect(w.sends).toHaveLength(0);
  });
  it("a row held from before activation is never sent, even later", async () => {
    const w = world(); w.owner({ created: "2026-11-08T23:59:59.000Z" });
    await w.run();
    expect(w.sends).toHaveLength(0);
    expect(w.outbox[0].status).toBe("held");
    expect(w.outbox[0].attempt_count).toBe(0);
  });
});
describe("one email to each current verified owner", () => {
  it("concurrent cron replays claim, send and settle a held owner email once", async () => {
    const w = world();
    const { row } = w.owner();
    cron.admin.mockReturnValue(w.admin);
    cron.transport.mockReturnValue(w.transport);
    cron.retention.mockResolvedValue({ ok: true, erasedAnswers: 0 });
    vi.stubEnv("CRON_SECRET", "synthetic-cron");
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    try {
      const pair = await replayPair(() => GET(new Request("https://example.invalid/api/cron/waitlist-decline-owner-email", {
        headers: { authorization: "Bearer synthetic-cron" },
      })));
      expect(pair.map((r) => r.status)).toEqual([200, 200]);
      const summaries = await Promise.all(pair.map((r) => r.json()));
      expect(summaries.map((s) => s.sent).sort()).toEqual([0, 1]);
      expect(w.sends).toHaveLength(1);
      expect(row).toMatchObject({ status: "sent", attempt_count: 1, provider_message_id: "msg-1" });
      expect(cron.retention).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    }
  });

  it("sends once per owner row, to that owner's confirmed address, and records it", async () => {
    const w = world(); const a = w.owner(); const b = w.owner();
    expect(await w.run({ invitationId: INV })).toMatchObject({ sent: 2, failed: 0 });
    expect(w.sends.map((s) => s.to).sort()).toEqual(["owner1@example.test", "owner2@example.test"]);
    expect(a.row).toMatchObject({ status: "sent", attempt_count: 1, provider_message_id: "msg-1" });
    expect(b.row.status).toBe("sent");
    expect(new Set(w.sends.map((s) => s.key)).size).toBe(2);
  });
  it("the idempotency key names the invitation AND the recipient, not only the payload", async () => {
    const w = world(); const a = w.owner();
    await w.run();
    expect(w.sends[0].key).toContain(`decline-owner/${INV}/${a.pid}`);
  });
  it("a changed address or app origin between an ambiguous send and its retry keeps the SAME key", async () => {
    const w = world(); const o = w.owner(); w.setMode("ambiguous");
    await w.run();
    const firstKey = w.sends[0].key;
    expect(firstKey).toMatch(/\/no-payload-digest$/);
    w.users.get(o.uid)!.email = "changed-address@example.test";
    w.setMode("accept");
    await dispatchDeclineOwnerEmail({ admin: w.admin, transport: w.transport, now: () => NOW, appOrigin: () => "https://other-origin.example.test" });
    const last = w.sends[w.sends.length - 1];
    expect(last.to).toBe("changed-address@example.test");
    expect(last.text).toContain("other-origin.example.test");
    expect(last.key).toBe(firstKey);
    expect(w.sends.every((x) => x.key === firstKey)).toBe(true);
  });
  it("the key carries no hash of the payload (nothing in it varies with the address or text)", async () => {
    const w = world(); w.owner(); w.owner();
    await w.run();
    for (const m of w.sends) expect(m.key).not.toMatch(/[0-9a-f]{64}/);
  });
  it("a provider refusal of a changed payload under the same key is a closed failure: no new send, no retry", async () => {
    const w = world(); const o = w.owner(); w.setMode("conflict");
    expect(await w.run()).toMatchObject({ failed: 1, sent: 0 });
    expect(o.row).toMatchObject({ status: "failed", last_error_code: "provider_rejected", attempt_count: 3 });
    w.setMode("accept");
    for (let i = 0; i < 5; i++) await w.run();
    expect(w.sends).toHaveLength(1);
    expect(o.row.status).toBe("failed");
  });
  it("120 eligible rows are all processed in one run, in batches, each exactly once", async () => {
    const w = world();
    for (let i = 0; i < 120; i++) w.owner();
    const out = await w.run();
    expect(out).toMatchObject({ sent: 120, remaining: 0 });
    expect(w.sends).toHaveLength(120);
    expect(new Set(w.sends.map((x) => x.key)).size).toBe(120);
    expect(w.outbox.every((r) => r.status === "sent" && r.attempt_count === 1)).toBe(true);
  });
  it("a spent time budget stops cleanly, reports the remainder, and the next run finishes without sending anything twice", async () => {
    const w = world();
    for (let i = 0; i < 120; i++) w.owner();
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let t = 0;
    const deps = { admin: w.admin, transport: w.transport, now: () => NOW, appOrigin: () => "https://hone.example.test", clock: () => t++, budgetMs: 70 };
    const first = await dispatchDeclineOwnerEmail(deps);
    expect(first.sent).toBeGreaterThan(0);
    expect(first.sent).toBeLessThan(120);
    expect(first.remaining).toBe(120 - first.sent);
    const line = spy.mock.calls.map((c) => String(c[0])).find((l) => l.includes("decline_owner_email_budget_spent")) ?? "";
    expect(line).toContain(`"remaining":${first.remaining}`);
    expect(line).not.toMatch(/@|example\.test|aaaaaaaa|bbbbbbbb/);
    t = 0;
    const second = await dispatchDeclineOwnerEmail({ ...deps, budgetMs: 100000 });
    expect(second).toMatchObject({ remaining: 0 });
    expect(first.sent + second.sent).toBe(120);
    expect(w.sends).toHaveLength(120);
    expect(new Set(w.sends.map((x) => x.key)).size).toBe(120);
  });
  it("a row that fails in this run is not picked up again in the same run", async () => {
    const w = world(); w.owner(); w.owner(); w.owner(); w.setMode("reject");
    await w.run();
    expect(w.sends).toHaveLength(3);
    expect(w.outbox.every((r) => r.attempt_count === 1)).toBe(true);
  });
  it("with more failing rows than one batch, each is still tried once in a run (the walk is keyset, not 'whatever is eligible next')", async () => {
    const w = world();
    for (let i = 0; i < 60; i++) w.owner();
    w.setMode("reject");
    await w.run();
    expect(w.sends).toHaveLength(60);
    expect(w.outbox.every((r) => r.attempt_count === 1 && r.status === "failed")).toBe(true);
  });
  it("two overlapping invocations send once per row", async () => {
    const w = world(); w.owner(); w.owner();
    await Promise.all([w.run(), w.run()]);
    expect(w.sends).toHaveLength(2);
  });
  it("a second sweep sends nothing more", async () => {
    const w = world(); w.owner(); w.owner();
    await w.run(); await w.run();
    expect(w.sends).toHaveLength(2);
  });
  it("the email says only what Sam approved and names no one", async () => {
    const w = world(); w.owner();
    await w.run();
    const m = w.sends[0];
    expect(m.subject).toBe("A waitlist response needs your attention");
    expect(m.text).toContain(WAITLIST_DECLINE_OWNER_BODY);
    expect(m.html).toContain("Review response");
    expect(m.text).toContain("https://hone.example.test/waitlist?followup=1#follow-up");
    const b = buildWaitlistDeclineOwnerEmail({ appOrigin: "https://hone.example.test/" });
    expect(b.subject).toBe(WAITLIST_DECLINE_OWNER_SUBJECT);
    expect(b.text).toBe(buildWaitlistDeclineOwnerEmail({ appOrigin: "https://hone.example.test" }).text);
  });
});
describe("the recipient is re-checked at send time", () => {
  it.each([
    ["no longer an owner", { role: "practitioner" }, "not_owner"],
    ["deactivated", { active: false }, "not_owner"],
    ["now in another studio", { studio: "99999999-9999-4999-8999-999999999999" }, "not_owner"],
    ["email not confirmed", { confirmed: false }, "unverified"],
  ])("%s: cancelled, nothing sent", async (_n, opts, code) => {
    const w = world(); const o = w.owner(opts);
    expect(await w.run()).toMatchObject({ cancelled: 1, sent: 0 });
    expect(w.sends).toHaveLength(0);
    expect(o.row).toMatchObject({ status: "cancelled", last_error_code: code });
  });
  it("a deleted practitioner is cancelled as no_recipient", async () => {
    const w = world(); const o = w.owner(); w.pracs.delete(o.pid);
    await w.run();
    expect(o.row).toMatchObject({ status: "cancelled", last_error_code: "no_recipient" });
  });
  it("one ineligible owner does not stop the other", async () => {
    const w = world(); w.owner({ confirmed: false }); const ok = w.owner();
    expect(await w.run()).toMatchObject({ sent: 1, cancelled: 1 });
    expect(ok.row.status).toBe("sent");
  });
});
describe("failure, retry, and no duplicates", () => {
  it("a provider rejection is recorded with a closed code and no provider text", async () => {
    const w = world(); const o = w.owner(); w.setMode("reject");
    expect(await w.run()).toMatchObject({ failed: 1 });
    expect(o.row).toMatchObject({ status: "failed", last_error_code: "provider_rejected" });
    expect(JSON.stringify(w.writes)).not.toContain("synthetic");
  });
  it("an ambiguous send is a retryable timeout and retries under the SAME key", async () => {
    const w = world(); const o = w.owner(); w.setMode("ambiguous");
    await w.run();
    expect(o.row).toMatchObject({ status: "failed", last_error_code: "timeout" });
    const firstKey = w.sends[0].key;
    w.setMode("accept");
    await w.run();
    expect(o.row.status).toBe("sent");
    expect(w.sends[w.sends.length - 1].key).toBe(firstKey);
  });
  it("the reviewed retry budget is 3 attempts within 23 hours (inside the provider's ~24h key life), as single constants", () => {
    expect(DECLINE_OWNER_EMAIL_MAX_ATTEMPTS).toBe(3);
    expect(DECLINE_OWNER_EMAIL_RETRY_WINDOW_HOURS).toBe(23);
  });
  it("stops after 3 attempts however many sweeps run, and stays failed", async () => {
    const w = world(); const o = w.owner(); w.setMode("reject");
    for (let i = 0; i < 12; i++) await w.run();
    expect(o.row.attempt_count).toBe(3);
    expect(o.row.status).toBe("failed");
    expect(w.sends).toHaveLength(3);
  });
  it("makes no attempt after 23 hours from the row's creation, and a never-sent held row becomes failed", async () => {
    process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE = "2026-11-01T00:00:00.000Z";
    const w = world(); const o = w.owner({ created: "2026-11-08T12:59:00.000Z" });
    await w.run();
    expect(w.sends).toHaveLength(0);
    expect(o.row).toMatchObject({ status: "failed", attempt_count: 0 });
  });
  it("a row just inside the window is still attempted", async () => {
    process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE = "2026-11-01T00:00:00.000Z";
    const w = world(); const o = w.owner({ created: "2026-11-08T13:01:00.000Z" });
    await w.run();
    expect(o.row.status).toBe("sent");
  });
  it("a failed row older than the window is not retried", async () => {
    process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE = "2026-11-01T00:00:00.000Z";
    const w = world(); const o = w.owner({ status: "failed", created: "2026-11-08T12:00:00.000Z" });
    o.row.attempt_count = 1;
    await w.run();
    expect(w.sends).toHaveLength(0);
    expect(o.row.attempt_count).toBe(1);
  });
  it("a row abandoned mid-send on its last attempt does not stay sending forever", async () => {
    const w = world(); const o = w.owner({ status: "sending" });
    o.row.attempt_count = 3; o.row.claimed_at = "2026-11-09T11:00:00.000Z";
    await w.run();
    expect(w.sends).toHaveLength(0);
    expect(o.row.status).toBe("failed");
  });
  it("rows from before activation are not expired either", async () => {
    const w = world(); const o = w.owner({ created: "2026-11-01T00:00:00.000Z" });
    await w.run();
    expect(o.row.status).toBe("held");
  });
  it("is the same at any cadence: the outcome depends on the row, not on how many sweeps ran", async () => {
    const a = world(); const oa = a.owner(); a.setMode("reject");
    for (let i = 0; i < 3; i++) await a.run();
    const b = world(); const ob = b.owner(); b.setMode("reject");
    for (let i = 0; i < 40; i++) await b.run();
    expect([oa.row.status, oa.row.attempt_count]).toEqual([ob.row.status, ob.row.attempt_count]);
  });
  it("a row abandoned mid-send is reclaimed only after the stale window", async () => {
    const w = world(); const o = w.owner({ status: "sending" });
    o.row.claimed_at = "2026-11-09T11:58:00.000Z";
    await w.run();
    expect(w.sends).toHaveLength(0);
    o.row.claimed_at = "2026-11-09T11:30:00.000Z";
    await w.run();
    expect(w.sends).toHaveLength(1);
    expect(o.row.status).toBe("sent");
  });
  it("sent and cancelled rows are never claimed again", async () => {
    const w = world(); w.owner({ status: "sent" }); w.owner({ status: "cancelled" });
    await w.run();
    expect(w.sends).toHaveLength(0);
  });
  it("never throws, even when the database client does", async () => {
    const boom = { from: () => { throw new Error("synthetic"); } } as unknown as SupabaseClient;
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(dispatchDeclineOwnerEmail({ admin: boom })).resolves.toEqual({ sent: 0, failed: 0, cancelled: 0, skipped: 0, remaining: 0 });
    expect(spy).toHaveBeenCalled();
  });
});
describe("what is written and logged", () => {
  it("log lines carry only a fixed event and a code or count", async () => {
    const w = world(); w.owner(); w.setMode("reject");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await w.run();
    const lines = spy.mock.calls.map((c) => String(c[0]));
    expect(lines.length).toBeGreaterThan(0);
    for (const l of lines) expect(l).not.toMatch(/@|owner\d|synthetic|aaaaaaaa|bbbbbbbb/);
  });
  it("the outbox patch never carries an address or any body text", async () => {
    const w = world(); w.owner();
    await w.run();
    const s = JSON.stringify(w.writes);
    expect(s).not.toMatch(/@example\.test|Someone responded|Review response/);
  });
});
describe("status shown in Hone, answers flag ON (tied to the OPEN follow-up, via ONE status-only read)", () => {
  const ACTOR = "dddddddd-0000-4000-8000-000000000001";
  const setStatus = (m: Record<string, "open" | "handled" | "booked" | "removed" | "unknown">) =>
    status.mockImplementation(async (_s: string, _a: string | null, ids: string[]) => {
      if (ids.some((id) => m[id] === "unknown")) return { kind: "unknown" };
      return { kind: "ok", byInvitation: new Map(ids.flatMap((id) => (m[id] && m[id] !== "unknown" ? [[id, m[id]] as const] : []))) };
    });
  const failedRow = (w: ReturnType<typeof world>, inv: string, created = "2026-11-09T11:00:00.000Z") => {
    const o = w.owner({ status: "failed", created });
    o.row.invitation_id = inv;
    return o;
  };
  beforeEach(() => {
    status.mockReset();
    process.env.WAITLIST_DECLINE_ANSWERS = "1";
  });
  afterEach(() => {
    delete process.env.WAITLIST_DECLINE_ANSWERS;
  });
  it("counts failed rows for responses that are still OPEN, once per response", async () => {
    const w = world();
    failedRow(w, "inv-open"); failedRow(w, "inv-open"); failedRow(w, "inv-handled");
    w.owner({ status: "sent" }); w.owner({ status: "held" });
    setStatus({ "inv-open": "open", "inv-handled": "handled" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 1 });
  });
  it("goes away once the response is handled, booked or removed, or has no follow-up", async () => {
    for (const st of ["handled", "booked", "removed", undefined] as const) {
      const w = world(); failedRow(w, "inv-1");
      setStatus(st ? { "inv-1": st } : {});
      expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 0 });
    }
  });
  it("makes ONE status call for all failed responses, with the verified actor, never the full follow-up read", async () => {
    const w = world(); failedRow(w, "inv-1"); failedRow(w, "inv-2"); failedRow(w, "inv-3");
    setStatus({ "inv-1": "open", "inv-2": "open", "inv-3": "handled" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 2 });
    expect(status).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalledWith(STUDIO, ACTOR, expect.arrayContaining(["inv-1", "inv-2", "inv-3"]));
    const src = readFileSync(join(process.cwd(), "lib/waitlist/decline-owner-email.ts"), "utf8");
    expect(src).toContain("readFollowUpStatuses");
    expect(src).not.toMatch(/readFollowUps\b|read_waitlist_followups/);
  });
  it("does not call the status read when there are no failed rows", async () => {
    const w = world(); w.owner({ status: "sent" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 0 });
  });
  const manyFailed = (w: ReturnType<typeof world>, n: number) => {
    for (let i = 0; i < n; i += 1) failedRow(w, `inv-${String(i).padStart(4, "0")}`);
  };
  const statusBy = (isOpen: (id: string) => boolean) =>
    status.mockImplementation(async (_s: string, _a: string | null, ids: string[]) => {
      expect(ids.length).toBeLessThanOrEqual(DECLINE_OWNER_EMAIL_FAILED_NOTICE_CAP);
      return { kind: "ok", byInvitation: new Map(ids.map((id) => [id, isOpen(id) ? "open" : "handled"] as const)) };
    });
  it("600 failed rows, 550 handled FIRST and 50 open: shows 50, not zero and not a prefix", async () => {
    const w = world(); manyFailed(w, 600);
    statusBy((id) => Number(id.slice(4)) >= 550);
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 50 });
  });
  it("600 failed rows all open: caps at 500+ without ever claiming a smaller exact number", async () => {
    const w = world(); manyFailed(w, 600);
    statusBy(() => true);
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: DECLINE_OWNER_EMAIL_FAILED_NOTICE_CAP, atLeast: true });
  });
  it("600 failed rows all handled: exactly zero, with no 'at least'", async () => {
    const w = world(); manyFailed(w, 600);
    statusBy(() => false);
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 0 });
  });
  it("never renders zero beside 'at least': if the page budget runs out with nothing open it is unknown", async () => {
    const w = world(); manyFailed(w, DECLINE_OWNER_EMAIL_FAILED_NOTICE_PAGE_ROWS * DECLINE_OWNER_EMAIL_FAILED_NOTICE_MAX_PAGES + 1);
    statusBy(() => false);
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "unknown" });
  });
  it("a size refusal from the database on a page of at most 500 ids is a contract surprise: unknown, never a count", async () => {
    const w = world(); failedRow(w, "inv-1");
    status.mockResolvedValue({ kind: "too_many" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "unknown" });
  });
  it("ignores rows from before activation", async () => {
    const w = world(); failedRow(w, "inv-1", "2026-11-08T00:00:00.000Z");
    setStatus({ "inv-1": "open" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 0 });
  });
  it("is zero while the feature is off", async () => {
    delete process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_ENABLED;
    const w = world(); failedRow(w, "inv-1");
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "ok", failed: 0 });
    expect(status).not.toHaveBeenCalled();
  });
  it("an unreadable status, a read error or no actor is unknown, not zero", async () => {
    const w = world(); failedRow(w, "inv-1");
    setStatus({ "inv-1": "unknown" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR)).toEqual({ kind: "unknown" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, null)).toEqual({ kind: "unknown" });
    const bad = { from: () => { throw new Error("x"); } } as unknown as SupabaseClient;
    expect(await getDeclineEmailStatus(bad, STUDIO, ACTOR)).toEqual({ kind: "unknown" });
  });
});
describe("status shown in Hone, answers flag OFF (exactly as shipped in #1407; 0325 may be absent)", () => {
  const ACTOR = "dddddddd-0000-4000-8000-000000000001";
  beforeEach(() => {
    status.mockReset();
    delete process.env.WAITLIST_DECLINE_ANSWERS;
  });
  it("counts failed rows only, since activation, and nothing else, without calling the 0325 function or needing an actor", async () => {
    const w = world(); w.owner({ status: "failed" }); w.owner({ status: "sent" }); w.owner({ status: "cancelled" }); w.owner({ status: "held" }); w.owner({ status: "failed", created: "2026-11-08T00:00:00.000Z" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, null, NOW)).toEqual({ kind: "ok", failed: 1 });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR, NOW)).toEqual({ kind: "ok", failed: 1 });
    expect(status).not.toHaveBeenCalled();
  });
  it("a failure ages out of the notice after 14 days (the outbox cannot say it was handled)", async () => {
    process.env.HONE_WAITLIST_DECLINE_OWNER_EMAIL_SINCE = "2026-10-01T00:00:00.000Z";
    const w = world(); w.owner({ status: "failed", created: "2026-10-26T11:00:00.000Z" }); w.owner({ status: "failed", created: "2026-10-27T12:00:00.000Z" });
    expect(await getDeclineEmailStatus(w.admin, STUDIO, ACTOR, NOW)).toEqual({ kind: "ok", failed: 1 });
    expect(DECLINE_OWNER_EMAIL_FAILED_NOTICE_DAYS).toBe(14);
  });
  it("owner email on, answers off, 0325 absent: no 'unknown' and no call to the 0325 function", async () => {
    status.mockResolvedValue({ kind: "unknown" });
    const w = world(); w.owner({ status: "failed" });
    const out = await getDeclineEmailStatus(w.admin, STUDIO, ACTOR, NOW);
    expect(out.kind).toBe("ok");
    expect(status).not.toHaveBeenCalled();
  });
  it("a read error is still unknown, not zero", async () => {
    const bad = { from: () => { throw new Error("x"); } } as unknown as SupabaseClient;
    expect(await getDeclineEmailStatus(bad, STUDIO, null, NOW)).toEqual({ kind: "unknown" });
  });
});
describe("the sweep and the card share one eligibility rule", () => {
  beforeEach(() => ON());
  it.each([
    ["before activation", "2026-11-08T23:00:00.000Z", false],
    ["at activation", SINCE, true],
    ["after activation, inside the window", "2026-11-09T11:00:00.000Z", true],
  ])("a held row created %s is sent exactly when the shared helper says eligible", async (_n, created, eligible) => {
    const w = world(); w.owner({ created });
    expect(declineOwnerEmailRowEligible(created, new Date(SINCE), NOW)).toBe(eligible);
    await w.run();
    expect(w.sends.length > 0).toBe(eligible);
  });
});
