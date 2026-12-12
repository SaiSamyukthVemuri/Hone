import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { matchesPostgrestOr } from "../../../fixtures/postgrest-or-filter";
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
const h = vi.hoisted(() => {
  type Studio = { id: string; timezone: string; sms2h: boolean };
  type Appt = { id: string; studio_id: string; starts_at: string; sentAt: string | null; claimed: boolean };
  const state = {
    studios: new Map<string, Studio>(),
    appts: [] as Appt[],
    studioListReads: 0,
    candidateReads: 0,
    returnedByStudio: new Map<string, number>(),
    sendsById: new Map<string, number>(),
    saves: [] as string[],
    checkpoints: new Map<string, unknown>(),
    rotation: { version: 1, next: "email24h", known: [] } as unknown,
  };
  const joined = (a: Appt) => {
    const s = state.studios.get(a.studio_id)!;
    return {
      id: a.id, studio_id: a.studio_id, client_id: `client-${a.id}`, status: "confirmed", starts_at: a.starts_at,
      service: { name: "Consultation", default_duration_minutes: 30, pre_care_instructions: null },
      studio: { id: s.id, name: "Synthetic", timezone: s.timezone, send_confirmation_sms: false,
        send_24h_sms_reminders: false, send_2h_sms_reminders: s.sms2h, send_intake_reminders: false },
      client: { name: "Synthetic", email: null, phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, archived_at: null },
      practitioner: null,
    };
  };
  type Filter = [op: string, column: string, value: unknown];
  function query(table: string) {
    const filters: Filter[] = [];
    const ors: string[] = [];
    let selected = "";
    let limit = 1000;
    const val = (op: string, c: string) => filters.find(([o, col]) => o === op && col === c)?.[2];
    const answer = () => {
      if (table === "studios") {
        state.studioListReads += 1;
        const toggle = filters.find(([op]) => op === "eq")?.[1];
        const rows = [...state.studios.values()].filter((s) => toggle === "send_2h_sms_reminders" && s.sms2h).map((s) => ({ id: s.id, timezone: s.timezone }));
        return { data: rows, error: null };
      }
      if (table !== "appointments" || val("is", "sms_reminder_2h_sent_at") === undefined) return { data: [], error: null };
      state.candidateReads += 1;
      const from = Date.parse(String(val("gte", "starts_at"))), to = Date.parse(String(val("lte", "starts_at")));
      const rows = state.appts
        .filter((a) => a.sentAt === null && Date.parse(a.starts_at) >= from && Date.parse(a.starts_at) <= to)
        .filter((a) => ors.every((o) => matchesPostgrestOr(o, a)))
        .sort((x, y) => (x.starts_at === y.starts_at ? (x.id < y.id ? -1 : 1) : Date.parse(x.starts_at) - Date.parse(y.starts_at)))
        .slice(0, limit);
      for (const r of rows) state.returnedByStudio.set(r.studio_id, (state.returnedByStudio.get(r.studio_id) ?? 0) + 1);
      return { data: rows.map(joined), error: null };
    };
    const b: Record<string, unknown> = {};
    for (const m of ["order", "abortSignal", "range"]) b[m] = () => b;
    b.select = (s: string) => { selected = s; return b; };
    b.limit = (n: number) => { limit = n; return b; };
    b.or = (expr: string) => { ors.push(expr); return b; };
    for (const op of ["eq", "is", "lt", "gte", "lte"]) b[op] = (column: string, value: unknown) => { filters.push([op, column, value]); return b; };
    b.maybeSingle = () => {
      const a = state.appts.find((x) => x.id === val("eq", "id"));
      if (!a) return Promise.resolve({ data: null, error: null });
      const j = joined(a);
      if (selected.includes("client_id")) return Promise.resolve({ data: { status: "confirmed", client_id: j.client_id, client: j.client, studio: { send_24h_sms_reminders: false, send_2h_sms_reminders: j.studio.send_2h_sms_reminders } }, error: null });
      return Promise.resolve({ data: { status: "confirmed" }, error: null });
    };
    b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(answer).then(resolve, reject);
    return b;
  }
  const admin = {
    from: (table: string) => query(table),
    rpc: (fn: string, args: Record<string, unknown>) => {
      const a = state.appts.find((x) => x.id === args.p_appointment_id);
      if (fn === "claim_reminder_sms_send") {
        if (!a) return Promise.resolve({ data: [{ result: "not_found", starts_at: null }], error: null });
        if (a.sentAt || a.claimed) return Promise.resolve({ data: [{ result: "not_claimed", starts_at: a.starts_at }], error: null });
        a.claimed = true;
        return Promise.resolve({ data: [{ result: "claimed", starts_at: a.starts_at }], error: null });
      }
      if (fn === "record_sms_result") {
        if (a) { a.claimed = false; if (args.p_success === true) { a.sentAt = new Date().toISOString(); state.sendsById.set(a.id, (state.sendsById.get(a.id) ?? 0) + 1); } }
        return Promise.resolve({ data: null, error: null });
      }
      if (fn === "begin_appointment_sms_message") return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
      if (fn === "settle_sms_message") return Promise.resolve({ data: "settled", error: null });
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { state, admin };
});
vi.mock("@/lib/cron/reminder-scan-coordinator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cron/reminder-scan-coordinator")>();
  return { ...actual, createUpstashReminderScanCoordinator: () => ({
    acquire: async () => "offline-fixture",
    rotation: async () => structuredClone(h.state.rotation),
    checkpoint: async (_t: string, pass: string) => (h.state.checkpoints.has(pass) ? structuredClone(h.state.checkpoints.get(pass)) : null),
    renew: async () => true,
    save: async (_t: string, pass: string, s: unknown, r: unknown) => { h.state.checkpoints.set(pass, structuredClone(s)); h.state.rotation = structuredClone(r); h.state.saves.push(pass); return true; },
    release: async () => undefined,
  }) };
});
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: () => Promise.resolve() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.care" }));
import { GET } from "@/app/api/cron/appointment-reminders/route";

const ENV_KEYS = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const studio = (id: string, timezone: string, sms2h = true) => h.state.studios.set(id, { id, timezone, sms2h });
let next = 1;
const book = (studioId: string, startsAt: string, count = 1) => {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = uuid(next++);
    h.state.appts.push({ id, studio_id: studioId, starts_at: startsAt, sentAt: null, claimed: false });
    ids.push(id);
  }
  return ids;
};
async function scans(fromIso: string, untilIso: string) {
  const statuses = new Set<number>();
  for (let t = Date.parse(fromIso); t <= Date.parse(untilIso); t += 15 * 60_000) {
    vi.setSystemTime(new Date(t));
    const reads = h.state.studioListReads;
    const res = await GET(new Request("https://hone.care/api/cron/appointment-reminders"));
    statuses.add(res.status);
    expect(h.state.studioListReads - reads, "one studio read per SMS kind per run, never one per studio").toBe(2);
  }
  return [...statuses];
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.VERCEL_ENV;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  h.state.studios.clear();
  h.state.appts = [];
  h.state.studioListReads = 0;
  h.state.candidateReads = 0;
  h.state.returnedByStudio.clear();
  h.state.sendsById.clear();
  h.state.saves = [];
  h.state.checkpoints.clear();
  h.state.rotation = { version: 1, next: "email24h", known: [] };
  next = 1;
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"3c".repeat(16)}` }), { status: 201 }))));
  for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("Codex P2: SMS due ranges stay scoped to the studios that produced them", () => {
  it("1,000 SMS-disabled appointments at 09:00 UTC do not stop an enabled UTC studio's 10:00 appointment getting its 2h text in the 08:00-09:00 band", async () => {
    const enabled = uuid(900_001), disabled = uuid(900_002);
    studio(enabled, "UTC");
    studio(disabled, "UTC", false);
    book(disabled, "2026-12-14T09:00:00.000Z", 1000);
    const [due] = book(enabled, "2026-12-14T10:00:00.000Z");
    const statuses = await scans("2026-12-14T08:00:00.000Z", "2026-12-14T08:45:00.000Z");
    expect(h.state.sendsById.get(due) ?? 0).toBe(1);
    expect(statuses, "every run completes; the cap is never filled").toEqual([200]);
    expect(h.state.returnedByStudio.get(disabled) ?? 0).toBe(0);
  });
  it("several enabled studios in different zones with overlapping ranges each get their text once, while disabled and invalid-zone studios' rows are never read", async () => {
    const utc = uuid(900_011), kolkata = uuid(900_012), toronto = uuid(900_013), off = uuid(900_014), bad = uuid(900_015);
    studio(utc, "UTC");
    studio(kolkata, "Asia/Kolkata");
    studio(toronto, "America/Toronto");
    studio(off, "UTC", false);
    studio(bad, "Not/AZone");
    const due = [
      ...book(utc, "2026-12-14T10:00:00.000Z"),
      ...book(kolkata, "2026-12-14T10:30:00.000Z"),
      ...book(toronto, "2026-12-14T15:30:00.000Z"),
    ];
    for (const s of [off, bad]) for (const t of ["2026-12-14T09:00:00.000Z", "2026-12-14T10:30:00.000Z", "2026-12-14T15:30:00.000Z"]) book(s, t, 300);
    const statuses = await scans("2026-12-14T07:45:00.000Z", "2026-12-14T15:30:00.000Z");
    expect(statuses).toEqual([200]);
    expect(due.map((id) => h.state.sendsById.get(id) ?? 0)).toEqual([1, 1, 1]);
    expect([h.state.returnedByStudio.get(off) ?? 0, h.state.returnedByStudio.get(bad) ?? 0]).toEqual([0, 0]);
    expect(h.state.returnedByStudio.get(toronto)).toBe(1);
  });
});
