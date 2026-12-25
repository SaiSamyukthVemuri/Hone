import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permissionRpc, withRowStampFacts } from "@/tests/lib/sms/helpers/permission-facts";
import { claimRowV2 } from "../../../fixtures/reminder-claim-v2";
import { matchesPostgrestOr } from "../../../fixtures/postgrest-or-filter";
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
const h = vi.hoisted(() => {
  const state = {
    pass: "sms_reminder_2h_sent_at" as string,
    startsAt: "2026-12-14T13:30:00.000Z",
    timezone: "America/Toronto",
    claims: [] as Array<{ start: string; end: string }>,
    sentAt: null as string | null,
    smsCandidateReads: 0,
    smsRowsReturned: 0,
    alerts: [] as Array<{ event: string; details?: unknown }>,
    claimed: false,
    recorded: [] as boolean[],
    settled: [] as unknown[],
    jumpAtBeginTo: null as string | null,
    jumpAtNoteTo: null as string | null,
    studioRead: "ok" as "ok" | "error" | "throw",
    emailReads: 0,
    saves: [] as Array<{ pass: string; complete: boolean }>,
    heartbeats: 0,
    reopened: false,
  };
  const appt = () => ({
    id: "00000000-0000-4000-8000-000000000001",
    studio_id: "studio-1",
    client_id: "client-1",
    status: "confirmed",
    starts_at: state.startsAt,
    service: { name: "Consultation", default_duration_minutes: 30, pre_care_instructions: null },
    studio: {
      id: "studio-1",
      name: "Willow",
      timezone: state.timezone,
      send_confirmation_sms: false,
      send_24h_sms_reminders: true,
      send_2h_sms_reminders: true,
      send_intake_reminders: false,
    },
    client: {
      name: "Client", email: null, phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", archived_at: null,
      sms_opted_out_at: state.reopened ? "2026-10-01T00:00:00Z" : null, sms_opt_out_source: state.reopened ? "twilio_stop" : null,
    },
    practitioner: null,
  });
  type Filter = [op: string, column: string, value: unknown];
  function query(table: string) {
    const filters: Filter[] = [];
    const ors: string[] = [];
    const answer = () => {
      if (filters.some(([op, c]) => op === "eq" && /_email_fallback$/.test(String(c)))) return { data: [], error: null };
      const mine = filters.some(([op, c]) => op === "is" && c === state.pass);
      const from = filters.find(([op, c]) => op === "gte" && c === "starts_at")?.[2];
      const to = filters.find(([op, c]) => op === "lte" && c === "starts_at")?.[2];
      const start = Date.parse(state.startsAt);
      if (table === "studios") {
        if (state.studioRead === "throw") throw new Error("synthetic studio read failure");
        if (state.studioRead === "error") return { data: null, error: { message: "synthetic studio read failure" } };
        return { data: [{ id: "studio-1", timezone: state.timezone }], error: null };
      }
      if (table === "appointments" && filters.some(([op, c]) => op === "is" && typeof c === "string" && c.startsWith("reminder_"))) state.emailReads += 1;
      const inRange = typeof from === "string" && typeof to === "string" && start >= Date.parse(from) && start <= Date.parse(to);
      const sms = state.pass.startsWith("sms") && mine;
      const due = !sms || ors.every((o) => matchesPostgrestOr(o, { starts_at: state.startsAt, id: appt().id, studio_id: appt().studio_id }));
      const rows = table === "appointments" && mine && inRange && due && state.sentAt === null ? [appt()] : [];
      if (sms) { state.smsCandidateReads += 1; state.smsRowsReturned += rows.length; }
      return { data: rows, error: null };
    };
    const b: Record<string, unknown> = {};
    for (const m of ["select", "order", "limit", "abortSignal", "not", "filter", "range"]) b[m] = () => b;
    b.or = (expr: string) => { ors.push(expr); return b; };
    for (const op of ["eq", "is", "lt", "gt", "gte", "lte"]) {
      b[op] = (column: string, value: unknown) => {
        filters.push([op, column, value]);
        return b;
      };
    }
    b.maybeSingle = () => Promise.resolve({ data: appt(), error: null });
    b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve().then(answer).then(resolve, reject);
    return b;
  }
  const admin = {
    from: (table: string) => query(table),
    rpc: (fn: string, args: Record<string, unknown>) => {
      if (fn === "sms_send_permission_facts" && state.reopened) {
        const base = permissionRpc(fn, args)!.data as Record<string, unknown>;
        const keywords = [{ sender: "+15550001111", last_stop_at: "2026-10-01T00:00:00Z", last_start_at: "2026-10-02T00:00:00Z" }];
        return Promise.resolve({ data: { ...base, keywords: withRowStampFacts(keywords, args?.p_row_stop_at) }, error: null }) as never;
      }
      const permission = permissionRpc(fn, args);
      if (permission) return Promise.resolve(permission) as never;
      if (fn === "appointment_reminder_claim_is_current") return Promise.resolve({ data: true, error: null });
      if (fn === "claim_appointment_reminder_v2") {
        const start = String(args.p_window_start), end = String(args.p_window_end);
        state.claims.push({ start, end });
        const s = Date.parse(state.startsAt);
        if (s < Date.parse(start) || s > Date.parse(end)) return Promise.resolve({ data: [claimRowV2({ result: "outside_window", starts_at: state.startsAt })], error: null });
        if (state.sentAt || state.claimed) return Promise.resolve({ data: [claimRowV2({ result: "not_claimed", starts_at: state.startsAt })], error: null });
        state.claimed = true;
        return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: state.startsAt })], error: null });
      }
      if (fn === "record_appointment_reminder_v2") {
        state.recorded.push(args.p_success === true);
        state.claimed = false;
        if (args.p_success === true) state.sentAt = new Date().toISOString();
        return Promise.resolve({ data: null, error: null });
      }
      if (fn === "begin_appointment_sms_message") {
        if (state.jumpAtBeginTo) { vi.setSystemTime(new Date(state.jumpAtBeginTo)); state.jumpAtBeginTo = null; }
        return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
      }
      if (fn === "note_sms_send_destination") {
        if (state.jumpAtNoteTo) { vi.setSystemTime(new Date(state.jumpAtNoteTo)); state.jumpAtNoteTo = null; }
        return Promise.resolve({ data: null, error: null });
      }
      if (fn === "settle_sms_message") { state.settled.push(args.p_skip_reason ?? args.p_outcome); return Promise.resolve({ data: "settled", error: null }); }
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { state, admin };
});
vi.mock("@/lib/cron/reminder-scan-coordinator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cron/reminder-scan-coordinator")>();
  return { ...actual, createUpstashReminderScanCoordinator: () => ({
    acquire: async () => "offline-fixture", rotation: async () => ({ version: 1 as const, next: "email24h" as const, known: [] }),
    checkpoint: async () => null, renew: async () => true, release: async () => undefined,
    save: async (_t: string, pass: string, state: { complete: boolean }) => { h.state.saves.push({ pass, complete: state.complete }); return true; },
  }) };
});
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: () => { h.state.heartbeats += 1; return Promise.resolve(); } }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: (a: { event: string; studioId?: string; safeDetails?: unknown }) => { h.state.alerts.push(a.studioId ? { event: a.event, details: a.safeDetails, studioId: a.studioId } as never : { event: a.event, details: a.safeDetails }); return Promise.resolve(); } }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.care" }));
import { GET } from "@/app/api/cron/appointment-reminders/route";
const ENV_KEYS = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_HONE_REGISTRATION_ENABLED"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let twilio: ReturnType<typeof vi.fn>;
let logs: string[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.VERCEL_ENV;
  delete process.env.TWILIO_HONE_REGISTRATION_ENABLED;
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  h.state.claims = [];
  h.state.sentAt = null;
  h.state.smsCandidateReads = 0;
  h.state.smsRowsReturned = 0;
  h.state.alerts = [];
  h.state.claimed = false;
  h.state.recorded = [];
  h.state.settled = [];
  h.state.jumpAtBeginTo = null;
  h.state.jumpAtNoteTo = null;
  h.state.studioRead = "ok";
  h.state.emailReads = 0;
  h.state.saves = [];
  h.state.heartbeats = 0;
  h.state.reopened = false;
  twilio = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"3c".repeat(16)}` }), { status: 201 })));
  vi.stubGlobal("fetch", twilio);
  logs = [];
  const keep = (...a: unknown[]) => { logs.push(a.map(String).join(" ")); };
  vi.spyOn(console, "log").mockImplementation(keep);
  vi.spyOn(console, "info").mockImplementation(keep);
  vi.spyOn(console, "warn").mockImplementation(keep);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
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
function setup(pass: "24h" | "2h", timezone: string, startsAt: string) {
  h.state.pass = `sms_reminder_${pass}_sent_at`;
  h.state.timezone = timezone;
  h.state.startsAt = startsAt;
}
async function scanAt(nowIso: string, status = 200) {
  vi.setSystemTime(new Date(nowIso));
  const before = twilio.mock.calls.length;
  const res = await GET(new Request("https://hone.care/api/cron/appointment-reminders"));
  expect(res.status).toBe(status);
  return twilio.mock.calls.length - before;
}
async function firstSend(fromIso: string, untilIso: string): Promise<string | null> {
  for (let t = Date.parse(fromIso); t <= Date.parse(untilIso); t += 15 * 60_000) {
    if (await scanAt(new Date(t).toISOString())) return new Date(t).toISOString();
  }
  return null;
}
describe("HON-233: reminder texts respect 8 AM to 9 PM in the studio's own timezone", () => {
  it("a 2h reminder for an 8:30 AM Toronto appointment is not sent at 6:30 AM; it goes at 8:00 AM", async () => {
    setup("2h", "America/Toronto", "2026-12-14T13:30:00.000Z");
    expect(await scanAt("2026-12-14T11:30:00.000Z")).toBe(0);
    expect(await firstSend("2026-12-14T05:00:00.000Z", "2026-12-14T13:30:00.000Z")).toBe("2026-12-14T13:00:00.000Z");
    expect(h.state.claims.at(-1)).toEqual({ start: "2026-12-14T13:30:00.000Z", end: "2026-12-14T13:30:00.000Z" });
  });
  it("#1941 after #2222: a client reopened by START after a Twilio STOP still gets the 8:30 AM text at 8:00 AM, never at 6:30 AM", async () => {
    h.state.reopened = true;
    setup("2h", "America/Toronto", "2026-12-14T13:30:00.000Z");
    expect(await scanAt("2026-12-14T11:30:00.000Z")).toBe(0);
    expect(await firstSend("2026-12-14T05:00:00.000Z", "2026-12-14T13:30:00.000Z")).toBe("2026-12-14T13:00:00.000Z");
  });
  it("control: an in-hours 2h reminder still goes out on the scan it does today", async () => {
    setup("2h", "America/Toronto", "2026-12-14T19:00:00.000Z");
    expect(await firstSend("2026-12-14T15:00:00.000Z", "2026-12-14T19:00:00.000Z")).toBe("2026-12-14T16:45:00.000Z");
  });
  it("a late-evening Kolkata appointment's 24h reminder moves back into the evening before 9 PM, never sent at 10:30 PM", async () => {
    setup("24h", "Asia/Kolkata", "2026-12-15T17:00:00.000Z");
    expect(await scanAt("2026-12-14T17:00:00.000Z")).toBe(0);
    const sent = await firstSend("2026-12-14T12:00:00.000Z", "2026-12-15T17:00:00.000Z");
    expect(sent, "first scan of the 6-9 PM band").toBe("2026-12-14T12:30:00.000Z");
  });
  it("an early-morning Auckland appointment's 24h reminder is not sent before 8 AM Auckland time", async () => {
    setup("24h", "Pacific/Auckland", "2026-12-15T18:30:00.000Z");
    const sent = await firstSend("2026-12-14T05:00:00.000Z", "2026-12-15T18:30:00.000Z");
    expect(sent).toBe("2026-12-14T19:00:00.000Z");
  });
  it("a reminder with no allowed time left is skipped, nothing reaches Twilio, and the skip is logged once", async () => {
    setup("2h", "America/Toronto", "2026-12-14T12:00:00.000Z");
    expect(await firstSend("2026-12-14T02:15:00.000Z", "2026-12-14T12:00:00.000Z")).toBeNull();
    expect(twilio).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.includes("sms_reminder_quiet_hours_skipped"))).toHaveLength(1);
  });
  it("Sam, 11 Dec: a 2h reminder whose only allowed time is the evening before (7:30 AM appointment) is skipped, never sent at 9 PM, and the reason is logged once", async () => {
    setup("2h", "America/Toronto", "2026-12-14T12:30:00.000Z");
    expect(await firstSend("2026-12-13T22:00:00.000Z", "2026-12-14T12:30:00.000Z")).toBeNull();
    expect(twilio).not.toHaveBeenCalled();
    const skipped = logs.filter((l) => l.includes("sms_reminder_quiet_hours_skipped"));
    expect(skipped).toHaveLength(1);
    expect(skipped[0]).toMatch(/"skip_reason":"previous_evening_only"/);
    expect(skipped[0]).not.toMatch(/604-555-0199|"Client"|Willow/);
  });
  it("P2: the SMS candidate read carries the due-start filter, so a reminder that is not yet due is not read and cannot fill the scan cap", async () => {
    setup("2h", "America/Toronto", "2026-12-14T13:30:00.000Z");
    expect(await scanAt("2026-12-14T11:30:00.000Z")).toBe(0);
    expect(h.state.smsRowsReturned).toBe(0);
    expect(await scanAt("2026-12-14T12:15:00.000Z")).toBe(0);
    expect(h.state.smsRowsReturned).toBe(0);
    expect(await scanAt("2026-12-14T13:00:00.000Z")).toBe(1);
    expect([h.state.smsCandidateReads > 0, h.state.smsRowsReturned]).toEqual([true, 1]);
  });
  it("owner rule: an 8:00 AM appointment's 2h text is skipped, never sent, and the skip is logged once", async () => {
    setup("2h", "America/Toronto", "2026-12-14T13:00:00.000Z");
    expect(await firstSend("2026-12-13T22:00:00.000Z", "2026-12-14T13:00:00.000Z")).toBeNull();
    expect(twilio).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.includes("sms_reminder_quiet_hours_skipped") && l.includes("previous_evening_only"))).toHaveLength(1);
  });
  it("P3: a studio with an unrecognised time zone raises one operator alert a day and one warning per scan, never a skip log per reminder, and nothing is sent", async () => {
    setup("2h", "Not/AZone", "2026-12-14T15:00:00.000Z");
    expect(await firstSend("2026-12-13T23:30:00.000Z", "2026-12-14T15:00:00.000Z")).toBeNull();
    expect(twilio).not.toHaveBeenCalled();
    expect(h.state.alerts.filter((a) => a.event === "sms_reminder_studio_timezone_invalid")).toEqual([{ event: "sms_reminder_studio_timezone_invalid", details: { reason: "invalid_timezone", studio_id: "studio-1" } }]);
    const scans = (Date.parse("2026-12-14T15:00:00.000Z") - Date.parse("2026-12-13T23:30:00.000Z")) / (15 * 60_000) + 1;
    expect(logs.filter((l) => l.includes("sms_reminder_studio_timezone_invalid") && !l.includes("ops_alert"))).toHaveLength(scans);
    expect(logs.filter((l) => l.includes("sms_reminder_quiet_hours_skipped"))).toEqual([]);
  });
  it("a moved 2h band missed by a late tick (8:10 AM appointment, no scan between 8:00 and 8:10) is logged as skipped once, not lost silently", async () => {
    setup("2h", "America/Toronto", "2026-12-14T13:10:00.000Z");
    for (const t of ["2026-12-14T12:45:00.000Z", "2026-12-14T13:12:00.000Z", "2026-12-14T13:27:00.000Z", "2026-12-14T13:42:00.000Z"]) expect(await scanAt(t)).toBe(0);
    expect(twilio).not.toHaveBeenCalled();
    const skips = logs.filter((l) => l.includes("sms_reminder_quiet_hours_skipped"));
    expect(skips).toHaveLength(1);
    expect(skips[0]).toContain("no_allowed_time_left");
  });
  it("a moved reminder is sent once and its planned time and reason are logged", async () => {
    setup("2h", "America/Toronto", "2026-12-14T13:30:00.000Z");
    await firstSend("2026-12-14T05:00:00.000Z", "2026-12-14T13:30:00.000Z");
    for (const t of ["2026-12-14T13:15:00.000Z"]) expect(await scanAt(t)).toBe(0);
    expect(twilio).toHaveBeenCalledTimes(1);
    const moved = logs.filter((l) => l.includes("sms_reminder_quiet_hours_moved"));
    expect(moved).toHaveLength(1);
    expect(moved[0]).toMatch(/"reason":"moved_later".*"planned_send_at":"2026-12-14T13:00:00.000Z"|"planned_send_at":"2026-12-14T13:00:00.000Z".*"reason":"moved_later"/);
  });
  it("owner, 12 Dec: a text selected at 20:59:59 whose provider call would land at 21:00:00 is held at the recheck; the claim is released unsent, nothing reaches Twilio, and it is never sent twice", async () => {
    setup("2h", "America/Toronto", "2026-12-15T03:50:00.000Z");
    h.state.jumpAtBeginTo = "2026-12-15T02:00:00.000Z";
    expect(await scanAt("2026-12-15T01:59:59.000Z")).toBe(0);
    expect(twilio).not.toHaveBeenCalled();
    expect([h.state.claimed, h.state.sentAt, h.state.recorded, h.state.settled]).toEqual([false, null, [false], ["quiet_hours"]]);
    expect(logs.filter((l) => l.includes("sms_reminder_quiet_hours_deferred"))).toHaveLength(1);
    for (const t of ["2026-12-15T02:00:00.000Z", "2026-12-15T02:15:00.000Z", "2026-12-15T03:00:00.000Z", "2026-12-15T03:45:00.000Z"]) expect(await scanAt(t)).toBe(0);
    expect(twilio).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.includes("sms_reminder_quiet_hours_skipped") && l.includes("no_allowed_time_left"))).toHaveLength(1);
  });
  it("Codex P2: a destination note that lands the clock on 21:00:00 holds the text at the recheck; nothing reaches Twilio", async () => {
    setup("2h", "America/Toronto", "2026-12-15T03:50:00.000Z");
    h.state.jumpAtNoteTo = "2026-12-15T02:00:00.150Z";
    expect(await scanAt("2026-12-15T01:59:59.900Z")).toBe(0);
    expect(twilio).not.toHaveBeenCalled();
    expect([h.state.claimed, h.state.sentAt, h.state.recorded, h.state.settled]).toEqual([false, null, [false], ["quiet_hours"]]);
  });
  it("control: the same text with no clock change before the provider call is sent once at 20:59:59", async () => {
    setup("2h", "America/Toronto", "2026-12-15T03:50:00.000Z");
    expect(await scanAt("2026-12-15T01:59:59.000Z")).toBe(1);
    expect(await scanAt("2026-12-15T02:00:00.000Z")).toBe(0);
    expect([h.state.recorded, h.state.settled]).toEqual([[true], ["accepted"]]);
  });
  it.each(["error", "throw"] as const)("owner, 12 Dec + Codex P2: a failed studio-settings read (%s) holds every SMS reminder and reports the run incomplete: no send, no SMS rows read, SMS checkpoints untouched, the incomplete-scan alert fires, no success heartbeat, email passes still run; the text goes once the read recovers", async (mode) => {
    setup("2h", "America/Toronto", "2026-12-14T19:00:00.000Z");
    h.state.studioRead = mode;
    expect(await scanAt("2026-12-14T16:45:00.000Z", 500)).toBe(0);
    expect([h.state.smsRowsReturned, h.state.sentAt, h.state.claimed]).toEqual([0, null, false]);
    expect(h.state.emailReads).toBeGreaterThan(0);
    expect(h.state.saves.filter((x) => x.pass.startsWith("sms"))).toEqual([]);
    expect(h.state.saves.filter((x) => x.pass.startsWith("email")).length).toBeGreaterThan(0);
    expect(h.state.heartbeats).toBe(0);
    expect(h.state.alerts.filter((a) => a.event === "reminder_scan_incomplete")).toEqual([
      { event: "reminder_scan_incomplete", details: expect.objectContaining({ reason: "pass_held" }) },
    ]);
    h.state.studioRead = "ok";
    expect(await scanAt("2026-12-14T17:00:00.000Z")).toBe(1);
    expect(h.state.heartbeats).toBe(1);
    expect(h.state.saves.filter((x) => x.pass.startsWith("sms")).length).toBeGreaterThan(0);
    expect(await scanAt("2026-12-14T17:15:00.000Z")).toBe(0);
    expect(twilio).toHaveBeenCalledTimes(1);
  });
  it("control: a healthy studio read reports the run complete with one success heartbeat and no incomplete-scan alert", async () => {
    setup("2h", "America/Toronto", "2026-12-14T19:00:00.000Z");
    expect(await scanAt("2026-12-14T16:45:00.000Z")).toBe(1);
    expect(h.state.heartbeats).toBe(1);
    expect(h.state.alerts.filter((a) => a.event === "reminder_scan_incomplete")).toEqual([]);
  });
  it("owner, 12 Dec: a 24h text whose whole band was missed (scanner down 18:00-20:15 UTC) is never sent late, on any later scan up to the appointment; the skip is logged once", async () => {
    setup("24h", "America/Toronto", "2026-12-15T19:00:00.000Z");
    expect(await firstSend("2026-12-14T20:15:00.000Z", "2026-12-15T19:00:00.000Z")).toBeNull();
    expect(twilio).not.toHaveBeenCalled();
    expect(logs.filter((l) => l.includes("sms_reminder_quiet_hours_skipped") && l.includes("no_allowed_time_left"))).toHaveLength(1);
  });
});
