import { normalizePhoneForSms } from "@/lib/sms/phone";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";
import { claimRowV2 } from "../../../fixtures/reminder-claim-v2";
import { matchesPostgrestOr } from "../../../fixtures/postgrest-or-filter";
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async (_admin: unknown, phone: string) => ({ ok: true, suppressed: phone.endsWith("5550100") }) }));
const h = vi.hoisted(() => {
  type Kind = "24h" | "2h";
  type Studio = { id: string; timezone: string; sms: Record<Kind, boolean> };
  type Appt = { id: string; studio_id: string; starts_at: string; sent: Record<Kind, string | null>; claimed: Record<Kind, boolean>; consent: boolean; phone: string };
  const state = {
    alerts: [] as Array<{ event: string; details?: Record<string, unknown> }>,
    studios: new Map<string, Studio>(),
    appts: [] as Appt[],
    studioListReads: 0,
    candidateReads: 0,
    returnedByStudio: new Map<string, number>(),
    sends: [] as Array<{ id: string; kind: Kind; at: number }>,
    saves: [] as string[],
    checkpoints: new Map<string, unknown>(),
    rotation: { version: 1, next: "email24h", known: [] } as unknown,
  };
  const client = (a: Appt) => ({ name: "Synthetic", email: null, phone: a.phone, sms_consent_at: a.consent ? "2026-09-01T00:00:00Z" : null, sms_opted_out_at: null, archived_at: null });
  const joined = (a: Appt) => {
    const s = state.studios.get(a.studio_id)!;
    return {
      id: a.id, studio_id: a.studio_id, client_id: `client-${a.id}`, status: "confirmed", starts_at: a.starts_at,
      service: { name: "Consultation", default_duration_minutes: 30, pre_care_instructions: null },
      studio: { id: s.id, name: "Synthetic", timezone: s.timezone, send_confirmation_sms: false,
        send_24h_sms_reminders: s.sms["24h"], send_2h_sms_reminders: s.sms["2h"], send_intake_reminders: false },
      client: client(a),
      practitioner: null,
    };
  };
  type Filter = [op: string, column: string, value: unknown, extra?: unknown];
  function query(table: string) {
    const filters: Filter[] = [];
    const ors: string[] = [];
    let selected = "";
    let limit = 1000;
    const val = (op: string, c: string) => filters.find(([o, col]) => o === op && col === c)?.[2];
    const kindOf = (): Kind | null => val("is", "sms_reminder_24h_sent_at") !== undefined ? "24h" : val("is", "sms_reminder_2h_sent_at") !== undefined ? "2h" : null;
    const clientOk = (a: Appt) => {
      const c = client(a) as Record<string, unknown>;
      return filters.every(([op, col, v, extra]) => {
        if (!col.startsWith("client.")) return true;
        const field = col === "client.sms_phone" ? normalizePhoneForSms(a.phone) : c[col.slice(7)];
        if (op === "is") return v === null ? field === null : true;
        if (op === "not") return v === "is" && extra === null ? field !== null : true;
        if (op === "match") return typeof field === "string" && new RegExp(String(v)).test(field);
        return true;
      });
    };
    const answer = () => {
      if (table === "studios") {
        state.studioListReads += 1;
        const toggle = String(filters.find(([op]) => op === "eq")?.[1]);
        const kind: Kind = toggle.includes("24h") ? "24h" : "2h";
        return { data: [...state.studios.values()].filter((s) => s.sms[kind]).map((s) => ({ id: s.id, timezone: s.timezone })), error: null };
      }
      const kind = kindOf();
      if (table !== "appointments" || !kind) return { data: [], error: null };
      state.candidateReads += 1;
      const from = Date.parse(String(val("gte", "starts_at"))), to = Date.parse(String(val("lte", "starts_at")));
      const rows = state.appts
        .filter((a) => a.sent[kind] === null && Date.parse(a.starts_at) >= from && Date.parse(a.starts_at) <= to && clientOk(a))
        .filter((a) => ors.every((o) => matchesPostgrestOr(o, a)))
        .sort((x, y) => (x.starts_at === y.starts_at ? (x.id < y.id ? -1 : 1) : Date.parse(x.starts_at) - Date.parse(y.starts_at)))
        .slice(0, limit);
      for (const r of rows) state.returnedByStudio.set(r.studio_id, (state.returnedByStudio.get(r.studio_id) ?? 0) + 1);
      return { data: rows.map(joined), error: null };
    };
    const b: Record<string, unknown> = {};
    for (const m of ["order", "abortSignal", "range"]) b[m] = () => b;
    b.select = (sel: string) => { selected = sel; return b; };
    b.limit = (n: number) => { limit = n; return b; };
    b.or = (expr: string) => { ors.push(expr); return b; };
    b.not = (column: string, op: string, value: unknown) => { filters.push(["not", column, op, value]); return b; };
    b.filter = (column: string, op: string, value: unknown) => { filters.push([op, column, value]); return b; };
    for (const op of ["eq", "is", "lt", "gte", "lte"]) b[op] = (column: string, value: unknown) => { filters.push([op, column, value]); return b; };
    b.maybeSingle = () => {
      const a = state.appts.find((x) => x.id === val("eq", "id"));
      if (!a) return Promise.resolve({ data: null, error: null });
      const j = joined(a);
      if (selected.includes("client_id")) return Promise.resolve({ data: { status: "confirmed", client_id: j.client_id, client: j.client, studio: { send_24h_sms_reminders: j.studio.send_24h_sms_reminders, send_2h_sms_reminders: j.studio.send_2h_sms_reminders } }, error: null });
      return Promise.resolve({ data: { status: "confirmed" }, error: null });
    };
    b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(answer).then(resolve, reject);
    return b;
  }
  const kindOfType = (t: unknown): Kind => (t === "reminder_24h" ? "24h" : "2h");
  const admin = {
    from: (table: string) => query(table),
    rpc: (fn: string, args: Record<string, unknown>) => {
      const permission = permissionRpc(fn, args);
      if (permission) return Promise.resolve(permission) as never;
      const a = state.appts.find((x) => x.id === args.p_appointment_id);
      const kind = kindOfType(args.p_kind);
      if (fn === "appointment_reminder_claim_is_current" || fn === "begin_appointment_reminder_handoff") return Promise.resolve({ data: true, error: null });
      if (fn === "claim_appointment_reminder_v2") {
        if (!a) return Promise.resolve({ data: [claimRowV2({ result: "not_found", starts_at: null })], error: null });
        if (a.sent[kind] || a.claimed[kind]) return Promise.resolve({ data: [claimRowV2({ result: "not_claimed", starts_at: a.starts_at })], error: null });
        a.claimed[kind] = true;
        return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: a.starts_at })], error: null });
      }
      if (fn === "record_appointment_reminder_v2") {
        if (a) {
          a.claimed[kind] = false;
          if (args.p_success === true) { a.sent[kind] = new Date().toISOString(); state.sends.push({ id: a.id, kind, at: Date.now() }); }
        }
        return Promise.resolve({ data: "recorded", error: null });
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
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: (a: { event: string; safeDetails?: Record<string, unknown> }) => { h.state.alerts.push({ event: a.event, details: a.safeDetails }); return Promise.resolve(); } }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.care" }));
import { GET } from "@/app/api/cron/appointment-reminders/route";

const ENV_KEYS = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const studio = (id: string, timezone: string, sms2h = true, sms24h = false) => h.state.studios.set(id, { id, timezone, sms: { "24h": sms24h, "2h": sms2h } });
let next = 1;
const book = (studioId: string, startsAt: string, count = 1, consent = true, phone = "604-555-0199") => {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) {
    const id = uuid(next++);
    h.state.appts.push({ id, studio_id: studioId, starts_at: startsAt, sent: { "24h": null, "2h": null }, claimed: { "24h": false, "2h": false }, consent, phone });
    ids.push(id);
  }
  return ids;
};
const sendCount = (id: string, kind: "24h" | "2h") => h.state.sends.filter((x) => x.id === id && x.kind === kind).length;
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
  h.state.sends = [];
  h.state.alerts = [];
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
    expect(sendCount(due, "2h")).toBe(1);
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
    expect(due.map((id) => sendCount(id, "2h"))).toEqual([1, 1, 1]);
    expect([h.state.returnedByStudio.get(off) ?? 0, h.state.returnedByStudio.get(bad) ?? 0]).toEqual([0, 0]);
    expect(h.state.returnedByStudio.get(toronto)).toBe(1);
  });
});

const MIN = 60_000;
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const localMinute = (ms: number, tz: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", hour: "numeric", minute: "numeric" }).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return p.hour * 60 + p.minute;
};

describe("Codex P2 (4899401488): no persisted SMS cursor; every due reminder is read while its band is open", () => {
  it("1,000 next-day 22:00 rows (moved 18:00-21:00 band) do not hide a next-day 20:00 row whose band opens at 19:00", async () => {
    const utc = uuid(900_101);
    studio(utc, "UTC", false, true);
    book(utc, "2026-12-15T22:00:00.000Z", 1000);
    const [late] = book(utc, "2026-12-15T20:00:00.000Z");
    await scans("2026-12-14T18:00:00.000Z", "2026-12-14T21:00:00.000Z");
    const sent = h.state.sends.filter((x) => x.id === late && x.kind === "24h");
    expect(sent).toHaveLength(1);
    expect(sent[0].at).toBeGreaterThanOrEqual(Date.parse("2026-12-14T19:00:00.000Z"));
    expect(sent[0].at).toBeLessThan(Date.parse("2026-12-14T21:00:00.000Z"));
  });

  it.each([1])("generated runs (seed %i): across zones, enabled/disabled/invalid studios, both kinds and bursts, every reminder whose band admits a scan is sent exactly once inside its band and 8 AM-9 PM local; out-of-scope rows are never read", async (seed) => {
    const { planReminderSend } = await import("@/lib/sms/reminder-quiet-hours");
    const r = rng(seed);
    const zones = ["UTC", "America/Toronto", "Asia/Kolkata", "Pacific/Auckland", "America/Los_Angeles"];
    const T0 = Date.parse("2026-12-14T00:00:00.000Z");
    const studios: Array<{ id: string; tz: string; on: Record<"24h" | "2h", boolean>; valid: boolean }> = [];
    for (let i = 0; i < 12; i++) {
      const valid = i % 6 !== 5;
      const tz = valid ? zones[i % zones.length] : "Not/AZone";
      const on = { "24h": r() < 0.7, "2h": r() < 0.7 };
      const id = uuid(910_000 + i);
      studio(id, tz, on["2h"], on["24h"]);
      studios.push({ id, tz, on, valid });
    }
    for (let i = 0; i < 260; i++) {
      const s = studios[Math.floor(r() * studios.length)];
      const start = T0 + 30 * 60 * MIN + Math.floor(r() * 24 * 12) * 5 * MIN;
      book(s.id, new Date(start).toISOString(), r() < 0.08 ? 40 : 1);
    }
    const simFrom = T0 + 6 * 60 * MIN, simTo = T0 + 54 * 60 * MIN;
    await scans(new Date(simFrom).toISOString(), new Date(simTo).toISOString());
    const problems: string[] = [];
    for (const a of h.state.appts) {
      const s = studios.find((x) => x.id === a.studio_id)!;
      const start = Date.parse(a.starts_at);
      for (const kind of ["24h", "2h"] as const) {
        const sends = h.state.sends.filter((x) => x.id === a.id && x.kind === kind);
        if (!s.on[kind] || !s.valid) { if (sends.length) problems.push(`${kind} ${a.id} sent for out-of-scope studio`); continue; }
        const plan = planReminderSend(kind, start, s.tz)!;
        for (const x of sends) {
          const m = localMinute(x.at, s.tz);
          if (x.at < plan.dueFromMs || x.at >= start || m < 480 || m >= 1260) problems.push(`${kind} ${a.id} sent outside its band`);
        }
        if (sends.length > 1) problems.push(`${kind} ${a.id} sent ${sends.length} times`);
        let scanInBand = false;
        for (let t = Math.ceil(Math.max(plan.dueFromMs, simFrom) / (15 * MIN)) * 15 * MIN; t < Math.min(plan.dueUntilMs, start, simTo + 1); t += 15 * MIN) scanInBand = true;
        if (plan.reason !== "skipped_previous_evening" && scanInBand && sends.length === 0) problems.push(`${kind} ${a.starts_at} ${s.tz} ${plan.reason} never sent`);
      }
    }
    expect(problems.slice(0, 8)).toEqual([]);
    for (const s of studios.filter((x) => !x.valid || (!x.on["24h"] && !x.on["2h"]))) expect(h.state.returnedByStudio.get(s.id) ?? 0).toBe(0);
  }, 120_000);

  it("Codex 4899611941: 250 rows with an unusable phone (\"12\") at the head of the band are excluded by the read, so the valid text is sent once and every run succeeds", async () => {
    const utc = uuid(900_301);
    studio(utc, "UTC");
    book(utc, "2026-12-14T09:00:00.000Z", 250, true, "12");
    const [due] = book(utc, "2026-12-14T10:00:00.000Z");
    const statuses = await scans("2026-12-14T08:00:00.000Z", "2026-12-14T08:45:00.000Z");
    expect(statuses).toEqual([200]);
    expect(sendCount(due, "2h")).toBe(1);
    expect(h.state.sends).toHaveLength(1);
  });
  it("HON-252: 250 eight-digit phones do not keep the valid text behind them out of every page", async () => {
    const utc = uuid(900_401);
    studio(utc, "UTC");
    book(utc, "2026-12-14T09:00:00.000Z", 250, true, "12345678");
    const [due] = book(utc, "2026-12-14T10:00:00.000Z");
    const statuses = await scans("2026-12-14T08:00:00.000Z", "2026-12-14T08:45:00.000Z");
    expect(statuses).toEqual([200]);
    expect(h.state.alerts.filter((a) => a.event === "reminder_scan_incomplete")).toHaveLength(0);
    expect(h.state.appts.slice(0, 250).every((a) => !a.claimed["2h"] && !a.sent["2h"] && !a.sent["24h"])).toBe(true);
    expect(sendCount(due, "2h")).toBe(1);
    expect(h.state.sends).toHaveLength(1);
  });
  it("residual is visible: 250 phone-wide-STOP rows at the head of the band make every run report incomplete, never a silent success", async () => {
    const utc = uuid(900_201);
    studio(utc, "UTC");
    book(utc, "2026-12-14T09:00:00.000Z", 250, true, "604-555-0100");
    book(utc, "2026-12-14T10:00:00.000Z");
    const statuses = await scans("2026-12-14T08:00:00.000Z", "2026-12-14T08:45:00.000Z");
    expect(statuses).toEqual([500]);
    expect(h.state.alerts.filter((a) => a.event === "reminder_scan_incomplete")).toHaveLength(4);
  });
});

describe("the due-filter size limit", () => {
  it("200 enabled studios in one zone exceed the filter limit: the SMS pass is held, no SMS row is read, and the run reports pass_held", async () => {
    for (let i = 0; i < 200; i++) studio(uuid(920_000 + i), "UTC");
    book(uuid(920_000), "2026-12-14T10:00:00.000Z");
    const statuses = await scans("2026-12-14T08:00:00.000Z", "2026-12-14T08:00:00.000Z");
    expect(statuses).toEqual([500]);
    expect(h.state.candidateReads).toBe(0);
    expect(h.state.sends).toEqual([]);
    expect(h.state.alerts.find((a) => a.event === "reminder_scan_incomplete")?.details).toMatchObject({ reason: "pass_held" });
    const warned = vi.mocked(console.warn).mock.calls.map((c) => String(c[0]));
    expect(warned.filter((w) => w.includes('"sms_reminder_due_filter_too_large"')).length).toBeGreaterThan(0);
    expect(warned.filter((w) => w.includes('"sms_reminder_studio_read_failed"'))).toEqual([]);
  });
  it("control: 100 enabled studios stay under the limit and the due text is sent", async () => {
    for (let i = 0; i < 100; i++) studio(uuid(930_000 + i), "UTC");
    const [due] = book(uuid(930_000), "2026-12-14T10:00:00.000Z");
    expect(await scans("2026-12-14T08:00:00.000Z", "2026-12-14T08:00:00.000Z")).toEqual([200]);
    expect(sendCount(due, "2h")).toBe(1);
  });
});

describe("HON-252 filters invalid destinations before paging", () => {
  it.each(["12345678", "+14445550111", "+16041550199", "+442079460001", "+1234567890123456"])(
    "the first scan reaches the valid appointment behind 200 invalid numbers (%s), then a corrected number", async (phone) => {
      const id = uuid(900_081);
      studio(id, "UTC");
      const [first] = book(id, "2026-12-14T10:00:00.000Z", 200, true, phone);
      const [last] = book(id, "2026-12-14T10:00:00.000Z");
      const tick = "2026-12-14T08:00:00.000Z";
      expect(await scans(tick, tick)).toEqual([200]);
      expect(h.state.returnedByStudio.get(id)).toBe(1);
      expect(sendCount(last, "2h")).toBe(1);
      expect(h.state.appts.slice(0, 200).every((a) => !a.claimed["2h"] && !a.sent["2h"] && !a.sent["24h"])).toBe(true);
      h.state.appts[0].phone = "+1 (604) 555-0198";
      expect(await scans(tick, tick)).toEqual([200]);
      expect(sendCount(first, "2h")).toBe(1);
      expect(sendCount(last, "2h")).toBe(1);
      expect(h.state.sends).toHaveLength(2);
    },
  );
});
