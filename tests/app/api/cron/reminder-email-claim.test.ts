import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
const CODE = readFileSync(path.resolve(__dirname, "../../../../app/api/cron/appointment-reminders/route.ts"), "utf8")
  .split("\n")
  .filter((line) => !/^\s*\/\//.test(line))
  .join("\n");
const EMAIL_PASS_END = Math.min(
  ...["async function sendIntakeReminderPass", "async function sendSmsReminderPass"].map((s) => CODE.indexOf(s)).filter((i) => i > -1),
);
const EMAIL_PASS = CODE.slice(CODE.indexOf("async function sendReminderPass"), EMAIL_PASS_END);
describe("email reminder pass: source contract", () => {
  it("every send and the missing-token failure record are claimed first, a lost claim skips, and outcomes use record_email_result", () => {
    const claimIdx = EMAIL_PASS.indexOf("await claimEmailSendOutcome(admin, appt.id, emailType)");
    expect(claimIdx).toBeGreaterThan(-1);
    expect(EMAIL_PASS.indexOf("result = await sendFn(")).toBeGreaterThan(claimIdx);
    expect(EMAIL_PASS.indexOf("if (!token) {")).toBeGreaterThan(claimIdx);
    expect(EMAIL_PASS.match(/await sendFn\(/g) ?? []).toHaveLength(1);
    expect(EMAIL_PASS.match(/await claimEmailSendOutcome\(/g) ?? []).toHaveLength(1);
    expect(EMAIL_PASS).toMatch(/if \(!claimed\) \{\s*\n?\s*stats\.skipped \+= 1;\s*\n?\s*return;\s*\n?\s*\}/);
    expect(EMAIL_PASS).toMatch(/await recordEmailResult\(admin, appt\.id, emailType, false\);/);
    expect(EMAIL_PASS).toMatch(/await recordEmailResult\(admin, appt\.id, emailType, result\.ok\);/);
    expect(CODE).not.toMatch(/recordEmailAttempt/);
  });
  it("keeps attempt numbering, the reminder_24h / reminder_2h response keys and the cron auth gate, with no payment code", () => {
    expect(EMAIL_PASS).toMatch(/const attemptNumber = \(appt\[attemptsColumn\] as number\) \+ 1;/);
    expect(CODE).toMatch(/reminder_24h,\s*\n?\s*reminder_2h,/);
    expect(CODE).toMatch(/if \(!isAuthorizedCronRequest\(req\)\)/);
    expect(CODE).not.toMatch(/paymentIntents|refunds\.create|charges\.create|checkout\.sessions|STRIPE_ALLOW_LIVE_MODE/);
    const claimIdx = EMAIL_PASS.indexOf("await claimEmailSendOutcome(");
    for (const guard of ["[studioToggle]", "if (!appt.client?.email) return;"]) {
      expect(EMAIL_PASS.indexOf(guard)).toBeGreaterThan(-1);
      expect(claimIdx).toBeGreaterThan(EMAIL_PASS.indexOf(guard));
    }
    expect(EMAIL_PASS).toMatch(/if \(!wantsReminder && !intakeEnabled\) return;/);
  });
});
const race = vi.hoisted(() => ({
  start: "2026-10-22T12:00:00.000Z",
  freshStart: "2026-10-22T12:00:00.000Z" as string | null,
  readError: false, readErrorWithData: false, freshMissing: false,
  intakeOnly: false, intakeEnabled: false,
  intakeReads: [] as Array<{ data: { id: string; status: string } | null; error: { message: string } | null }>,
  authority: "legacy" as "legacy" | "operation" | "unavailable",
  probe: vi.fn(), op: vi.fn(),
  claimRpcMode: "normal" as "normal" | "error" | "throw" | "malformed",
  claimRpc: vi.fn(),
  incidentRead: "none" as "none" | "db_error" | "timeout" | "invalid_row" | "throw" | "timeout_once",
  incidentThrown: undefined as unknown, incidentCoordinationError: undefined as unknown,
  setupThrown: undefined as unknown, originThrown: undefined as unknown,
  incidentSqlState: "42703" as unknown,
  backlog: null as null | { channel: "email" | "sms"; skipped: number; eligible: number; reason: "toggle" | "destination" | "consent" | "claim" },
  sent: new Set<string>(),
  heartbeat: vi.fn(async () => undefined),
  alerts: vi.fn(async () => undefined),
  store: new Map<string, { value: string; expiry: number }>(),
  failStore: false,
  pages: [] as Array<{ cursor: string | null; orders: string[] }>,
  smsSend: vi.fn(async () => ({ ok: true, intakeLinkIncluded: false })),
  send: vi.fn(async () => ({ ok: true })),
  claim: vi.fn(async (_admin?: unknown, _id?: string, _kind?: string) => { void [_admin, _id, _kind]; return true; }),
  record: vi.fn(async () => undefined),
}));
vi.mock("@/lib/cron/reminder-scan-coordinator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cron/reminder-scan-coordinator")>();
  const get = (key: string) => {
    const entry = race.store.get(key);
    if (entry && entry.expiry <= Date.now()) { race.store.delete(key); return null; }
    return entry?.value ?? null;
  };
  return { ...actual, createUpstashReminderScanCoordinator: () => actual.createReminderScanCoordinator({
    async set(key, value, opts) {
      if (race.failStore) throw new Error("synthetic storage failure");
      if (get(key)) return null;
      race.store.set(key, { value, expiry: Date.now() + opts.ex * 1000 }); return "OK";
    },
    async eval(script, keys, args) {
      if (race.incidentCoordinationError !== undefined && script.includes("return {0,''}")) throw race.incidentCoordinationError;
      if (race.failStore) throw new Error("synthetic storage failure");
      if (script.includes("return {0,''}")) return get(keys[0]) === args[0] ? [1, get(keys[1]) ?? ""] : [0, ""];
      if (get(keys[0]) !== args[0]) return 0;
      if (script.includes("pexpireat")) {
        if (Number(args[2]) <= Date.now()) return 0;
        race.store.set(keys[1], { value: String(args[1]), expiry: Number(args[2]) });
        race.store.set(keys[2], { value: String(args[3]), expiry: Date.now() + Number(args[4]) * 1000 });
        race.store.set(keys[0], { value: String(args[0]), expiry: Date.now() + Number(args[5]) * 1000 }); return 1;
      }
      if (script.includes("'del'")) { race.store.delete(keys[0]); return 1; }
      race.store.set(keys[0], { value: String(args[0]), expiry: Date.now() + Number(args[1]) * 1000 }); return 1;
    },
  }) };
});
vi.mock("@/lib/email/reminder-authority-mode", () => ({ detectReminderAuthorityMode: async () => { race.probe(); return race.authority; } }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => { if (race.originThrown !== undefined) throw race.originThrown; return "https://example.invalid"; } }));
vi.mock("@/lib/intake/queries", () => ({ generateIntakeLinkUrl: () => "https://example.invalid/intake/synthetic", stampIntakeLinkIssued: async () => undefined }));
vi.mock("@/lib/booking/tokens", () => ({ generateCancellationToken: () => "synthetic-token" }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: race.heartbeat }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: race.alerts }));
vi.mock("@/lib/email/send-appointment", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email/send-appointment")>();
  const invokeClaim = async (original: Parameters<typeof actual.claimEmailSend>, richer = false) => {
    const admin = { rpc: async () => {
      race.claimRpc();
      if (race.claimRpcMode === "throw") throw new Error("SYNTHETIC_PRIVATE unavailable claim");
      if (race.claimRpcMode === "error") return { data: null, error: new Error("SYNTHETIC_PRIVATE unavailable claim") };
      if (race.claimRpcMode === "malformed") return { data: null, error: null };
      return { data: await race.claim(...original), error: null };
    } } as unknown as Parameters<typeof actual.claimEmailSend>[0];
    return richer ? actual.claimEmailSendOutcome(admin, original[1], original[2]) : actual.claimEmailSend(admin, original[1], original[2]);
  };
  return { claimEmailSend: (...args: Parameters<typeof actual.claimEmailSend>) => invokeClaim(args),
    claimEmailSendOutcome: (...args: Parameters<typeof actual.claimEmailSend>) => invokeClaim(args, true),
    sendAppointmentReminderOperation: race.op, recordEmailResult: race.record, logEmailFailure: vi.fn(),
    send24hReminderToClient: race.send, send2hReminderToClient: race.send, sendIntakeReminderToClient: race.send };
});
vi.mock("@/lib/sms/send-appointment", () => ({
  createLedgerBudget: () => ({}), send24hReminderSmsToClient: race.smsSend, send2hReminderSmsToClient: race.smsSend,
}));
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => { if (race.setupThrown !== undefined) throw race.setupThrown; return ({
    from: (table: string) => {
      let candidateColumn = "";
      let cursor: string | null = null;
      let limit = 50;
      const orders: string[] = [];
      const row = (id: string, skipped = false) => {
        const reason = race.backlog?.reason;
        return {
          id, studio_id: "synthetic-studio", client_id: "synthetic-client",
          status: "confirmed", starts_at: race.start, reminder_24h_send_attempts: 0,
          studio: { id: "synthetic-studio", name: "Synthetic", timezone: "UTC",
            send_24h_reminders: !race.intakeOnly && !(skipped && reason === "toggle"), send_intake_reminders: race.intakeOnly || race.intakeEnabled,
            send_24h_sms_reminders: !(skipped && reason === "toggle") },
          client: { name: "Synthetic", email: skipped && reason === "destination" ? null : "synthetic@example.invalid",
            phone: skipped && reason === "destination" ? null : "+15555550123",
            sms_consent_at: skipped && reason === "consent" ? null : "2026-10-01T00:00:00Z", sms_opted_out_at: null },
          service: null, practitioner: null,
        };
      };
      const answer = () => {
        const channel = race.backlog?.channel ?? "email";
        if (candidateColumn !== (channel === "email" ? "reminder_24h_sent_at" : "sms_reminder_24h_sent_at")) {
          return { data: [], error: null };
        }
        race.pages.push({ cursor, orders });
        if (race.incidentRead === "db_error") return { data: null, error: { message: "SYNTHETIC_PRIVATE PostgREST read failure", code: race.incidentSqlState } };
        if (race.incidentRead === "invalid_row") return { data: [row("SYNTHETIC_PRIVATE invalid row")], error: null };
        if (race.pages.length > 100) throw new Error("Candidate cursor did not advance");
        const rows = race.backlog ? Array.from({ length: race.backlog.skipped + race.backlog.eligible }, (_, i) =>
          row(`00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, i < race.backlog!.skipped),
        ) : [row("00000000-0000-4000-8000-000000000001")];
        return { data: rows.filter((r) => !race.sent.has(r.id) && (!cursor || r.id > cursor)).slice(0, limit), error: null };
      };
      const b = {
        select: () => b, eq: () => b,
        is: (column: string) => { candidateColumn = column; return b; },
        lt: () => b, gte: () => b, lte: () => b, abortSignal: () => b,
        order: (column: string) => { orders.push(column); return b; },
        limit: (n: number) => { limit = n; return b; },
        or: (filter: string) => {
          const match = filter.match(/id\.gt\.("[^"]+")/);
          if (!match) throw new Error("Expected keyset tie-breaker");
          cursor = JSON.parse(match[1]);
          return b;
        },
        maybeSingle: async () => {
          const intake = table === "client_intake_forms" ? race.intakeReads.shift() : null;
          if (table === "client_intake_forms" && !intake) throw new Error("Synthetic intake fixture exhausted");
          if (intake) return intake;
          if (table === "studios") return { data: row("00000000-0000-4000-8000-000000000001").studio, error: null };
          const data = race.freshMissing || (race.readError && !race.readErrorWithData) ? null : { ...row("00000000-0000-4000-8000-000000000001"), starts_at: race.freshStart };
          return { data, error: race.readError ? { message: "synthetic read failure" } : null };
        },
        then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
          if (race.incidentRead === "throw") { answer(); return Promise.reject(race.incidentThrown).then(resolve, reject); }
          const hangs = race.incidentRead === "timeout" || (race.incidentRead === "timeout_once" && race.pages.length === 0);
          if (hangs) { answer(); return new Promise(() => undefined); }
          return Promise.resolve(answer()).then(resolve);
        },
      };
      return b;
    },
  }); },
}));
import { GET } from "@/app/api/cron/appointment-reminders/route";
import { ReminderScanReadFailure } from "@/lib/cron/reminder-scan-coordinator";
const APPT_1 = "00000000-0000-4000-8000-000000000001";
const CRON_FAILED = { ok: false, error: "cron_failed", lead_alerts: { ran: false, reason: "recipient_not_configured" } };
type Spy = "claimRpc" | "claim" | "send" | "smsSend" | "record" | "heartbeat" | "op";
const run = () => GET(new Request("https://example.invalid"));
function expectCalls(calls: Partial<Record<Spy, number>>) {
  for (const [spy, times] of Object.entries(calls) as Array<[Spy, number]>) expect(race[spy]).toHaveBeenCalledTimes(times);
}
async function expectRun(status: number, calls: Partial<Record<Spy, number>> = {}) {
  const response = await run();
  expect(response.status).toBe(status);
  expectCalls(calls);
  return response;
}
const expectAlertDetails = (details: Record<string, unknown>) =>
  expect(race.alerts).toHaveBeenCalledWith(expect.objectContaining({ safeDetails: expect.objectContaining(details) }));
const expectNoLeak = (text = "SYNTHETIC_PRIVATE") => expect(JSON.stringify(race.alerts.mock.calls)).not.toContain(text);
function checkpoint(pass = "email24h") {
  const saved = race.store.get(`reminder_scan:v1:checkpoint:${pass}`);
  return saved ? JSON.parse(saved.value) : undefined;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-21T12:00:00.000Z"));
  race.store.clear(); race.store.set("reminder_scan:v1:rotation", { value: JSON.stringify({version:1,next:"email24h",known:[]}), expiry: Date.now() + 10800000 }); race.failStore = false;
  race.start = "2026-10-22T12:00:00.000Z"; race.freshStart = race.start;
  race.claimRpcMode = "normal"; race.claimRpc.mockClear();
  race.authority = "legacy"; race.probe.mockReset(); race.op.mockReset().mockResolvedValue({ kind: "held" });
  race.intakeEnabled = false; race.intakeOnly = false; race.intakeReads = [];
  race.readError = false; race.freshMissing = false; race.readErrorWithData = false; race.incidentRead = "none"; race.incidentSqlState = "42703"; race.incidentThrown = undefined; race.incidentCoordinationError = undefined;
  race.backlog = null; race.sent.clear(); race.pages = [];
  race.setupThrown = undefined; race.originThrown = undefined;
  race.heartbeat.mockReset().mockResolvedValue(undefined); race.alerts.mockReset().mockResolvedValue(undefined);
  race.send.mockClear(); race.smsSend.mockClear();
  race.claim.mockReset().mockResolvedValue(true);
  race.record.mockReset().mockImplementation(async () => undefined);
});
afterEach(() => { vi.useRealTimers(); });
describe("MSG-001 candidate eligibility and keyset paging", () => {
  it.each([
    ["INTAKE_AUTH probe", false], ["INTAKE_AUTH live", false], ["INTAKE_AUTH probe", true], ["INTAKE_AUTH live", true],
    ["POSTCLAIM_READ", false], ["POSTCLAIM_READ", true],
  ] as const)("%s error with data=%s cannot masquerade as a healthy completed scan", async (stage, withData) => {
    const incomplete = { data: { id: "synthetic-intake", status: "in_progress" }, error: null };
    const unavailable = { data: withData ? incomplete.data : null, error: { message: "SYNTHETIC_PRIVATE intake read error" } };
    race.intakeOnly = stage !== "POSTCLAIM_READ";
    race.intakeReads = stage === "INTAKE_AUTH probe" ? [unavailable] : [incomplete, unavailable];
    race.readError = stage === "POSTCLAIM_READ";
    race.readErrorWithData = withData;
    await expectRun(500, { send: 0, record: 0, heartbeat: 0, claimRpc: stage === "INTAKE_AUTH probe" ? 0 : 1 });
    if (race.readError && checkpoint()) expect(checkpoint().complete).toBe(false);
    expectAlertDetails({ reason: "read_or_handler", failure_stage: "handler", failure_category: "handler_error" });
    expectNoLeak("SYNTHETIC_PRIVATE");
    expectNoLeak("synthetic read failure");
  });
  it("INTAKE_AUTH known submission after probe retains existing no-send settlement", async () => {
    race.intakeOnly = true;
    race.intakeReads = [{ data: { id: "synthetic-intake", status: "in_progress" }, error: null }, { data: { id: "synthetic-intake", status: "submitted" }, error: null }];
    await expectRun(200, { claimRpc: 1, send: 0, heartbeat: 1 });
    expect(race.record).toHaveBeenCalledWith(expect.anything(), APPT_1, "reminder_24h", false);
  });
  it.each(["email", "sms"] as const)("INTAKE_AUTH plain %s reminder keeps no-CTA error degradation", async (channel) => {
    race.intakeEnabled = true;
    if (channel === "sms") race.backlog = { channel: "sms", reason: "toggle", skipped: 0, eligible: 1 };
    race.intakeReads = [{ data: null, error: { message: "SYNTHETIC_PRIVATE intake error" } }];
    await expectRun(200, channel === "email" ? { send: 1, heartbeat: 1 } : { smsSend: 1, send: 0, record: 0, heartbeat: 1 });
    expect(channel === "email" ? race.send : race.smsSend).toHaveBeenCalledWith(expect.objectContaining({ intakeUrl: null }));
  });
  it.each([
    ["POSTCLAIM_READ definite missing row without error remains an ordinary skip", () => { race.freshMissing = true; }],
    ["MSG002 refuses cached reminder when moved outside window", () => { race.freshStart = "2026-10-23T12:00:00.000Z"; }],
    ["MSG002 refuses cached reminder when moved within window", () => { race.freshStart = "2026-10-22T12:15:00.000Z"; }],
    ["MSG002 refuses cached reminder when missing current start", () => { race.freshStart = null; }],
    ["MSG002 refuses cached reminder when invalid current start", () => { race.freshStart = "invalid"; }],
    ["a definite false claim remains a legitimate skip that can complete the pass", () => { race.claim.mockResolvedValue(false); }],
  ] as const)("%s, without sending or settling the claim", async (_label, setup) => {
    setup();
    await expectRun(200, { claimRpc: 1, send: 0, record: 0, heartbeat: 1 });
  });
  it.each([
    ["the current read is a known success (LEGACY pre-0247 database)", () => {}],
    ["an unchanged instant has an equivalent timezone offset", () => { race.freshStart = "2026-10-22T08:00:00-04:00"; }],
    ["INTAKE_AUTH knows a standalone intake is incomplete", () => {
      race.intakeOnly = true;
      race.intakeReads = Array.from({ length: 2 }, () => ({ data: { id: "synthetic-intake", status: "in_progress" }, error: null }));
    }],
  ] as const)("sends and settles once when %s, never touching the operation authority", async (_label, setup) => {
    setup();
    await expectRun(200, { claimRpc: 1, send: 1, heartbeat: 1, op: 0 });
    expect(race.record).toHaveBeenCalledWith(expect.anything(), APPT_1, "reminder_24h", true);
  });
  it.each([
    ["email", "toggle"], ["email", "destination"],
    ["sms", "toggle"], ["sms", "destination"], ["sms", "consent"],
  ] as const)("pages past 100 %s candidates skipped for %s", async (channel, reason) => {
    race.backlog = { channel, reason, skipped: 100, eligible: 1 };
    await expectRun(200, channel === "email" ? { send: 1 } : { smsSend: 1 });
    expect(race.pages).toHaveLength(3);
    expect(race.pages[1].cursor).toBe("00000000-0000-4000-8000-000000000050");
    expect(race.pages.every((p) => p.orders.join(",") === "starts_at,id")).toBe(true);
  });
  it("does not skip unsent rows when earlier successful sends leave the selection", async () => {
    race.backlog = { channel: "email", reason: "claim", skipped: 50, eligible: 1 };
    race.claim.mockImplementation(async (_admin?: unknown, id?: string) => {
      const n = Number(id?.slice(-12));
      return n > 50 || n % 2 === 0;
    });
    race.record.mockImplementation(async (_admin?: unknown, id?: string, _kind?: unknown, success?: boolean) => {
      if (id && success) race.sent.add(id);
    });
    await expectRun(200, { send: 26, claim: 51 });
    expect(race.pages).toHaveLength(2);
  });
  it.each(["email", "sms"] as const)("caps actual %s attempts at 50 despite a larger eligible backlog", async (channel) => {
    race.backlog = { channel, reason: "toggle", skipped: 0, eligible: 120 };
    await expectRun(500, { heartbeat: 0, ...(channel === "email" ? { send: 50 } : { smsSend: 50 }) });
    expect(race.pages).toHaveLength(1);
  });
  it.each([["email", "toggle"], ["sms", "consent"], ["email", "claim"]] as const)("#995 bounded continuation reaches the tail behind 1000 %s %s skips", async (channel, reason) => {
    race.backlog = { channel, reason, skipped: 1000, eligible: 1 };
    if (reason === "claim") race.claim.mockImplementation(async (_admin?: unknown, id?: string) => Number(id?.slice(-12)) > 1000);
    let finalStatus = 0;
    for (let invocation = 0; invocation < 6; invocation++) {
      const [before, claims] = [race.pages.length, race.claim.mock.calls.length];
      const response = await run();
      finalStatus = response.status;
      expect(race.pages.length - before).toBeLessThanOrEqual(8);
      expect(race.claim.mock.calls.length - claims).toBeLessThanOrEqual(200);
      if (invocation < 5) { expect(response.status).toBe(500); expect(race.heartbeat).not.toHaveBeenCalled(); }
    }
    expect(finalStatus).toBe(200);
    expect(channel === "email" ? race.send : race.smsSend).toHaveBeenCalledTimes(1);
    expect(race.heartbeat).toHaveBeenCalledTimes(1);
    expectNoLeak("00000000-");
  });
  it("#995 unavailable claim stops after one row and rotates to the other passes next invocation", async () => {
    race.backlog = { channel: "sms", reason: "toggle", skipped: 0, eligible: 1001 };
    race.smsSend.mockResolvedValueOnce({ ok: false, skipped: true, reason: "reminder_claim_unavailable" } as never);
    await expectRun(500, { smsSend: 1, heartbeat: 0 });
    expect(race.pages).toHaveLength(1);
    expect(checkpoint("sms24h").after).toBeNull();
    expect(JSON.parse(race.store.get("reminder_scan:v1:rotation")!.value).next).toBe("sms2h");
    await expectRun(500, { smsSend: 51, heartbeat: 0 });
    expect(race.smsSend).toHaveBeenNthCalledWith(2, expect.objectContaining({ appointmentId: APPT_1 }));
  });
  it("#995 overlapping GET cannot read candidates or dispatch while the first lease is held", async () => {
    let entered!: () => void; let release!: () => void;
    const gate = new Promise<void>((resolve) => { entered = resolve; });
    race.send.mockImplementationOnce(async () => { entered(); await new Promise<void>((resolve) => { release = resolve; }); return { ok: true }; });
    const first = run();
    await gate;
    const pages = race.pages.length;
    await expectRun(500, { send: 1, heartbeat: 0 });
    expect(race.pages).toHaveLength(pages);
    release(); expect((await first).status).toBe(200);
    expect(race.heartbeat).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["#995 corrupt cursor refuses dispatch, success heartbeat and private diagnostic data", 0, {}, () => {
      race.store.set("reminder_scan:v1:checkpoint:email24h", { value: "PRIVATE malformed cursor", expiry: Date.now() + 10800000 });
    }],
    ["#995 storage outage is fail closed before any query, claim or provider dispatch", 0,
      { failure_stage: "acquire", failure_category: "coordination_unavailable" }, () => { race.failStore = true; }],
    ["incident diagnostics distinguish invalid rows from reads without exposing the rejected cursor", 1,
      { failure_stage: "validate", failure_category: "invalid_row", candidates_scanned: 0, candidate_queries: 1 }, () => { race.incidentRead = "invalid_row"; }],
  ] as const)("%s", async (_label, pages, details, setup) => {
    setup();
    await expectRun(500, { claim: 0, send: 0, smsSend: 0, heartbeat: 0 });
    expect(race.pages).toHaveLength(pages);
    expectAlertDetails(details);
    expectNoLeak("PRIVATE");
  });
  it("#995 all-state expiry after unfinished work cannot become a healthy empty-window run", async () => {
    race.backlog = { channel: "email", reason: "toggle", skipped: 1000, eligible: 1 };
    await expectRun(500);
    vi.advanceTimersByTime(10800001);
    race.start = new Date(Date.now() + 86400000).toISOString(); race.freshStart = race.start;
    race.backlog = { channel: "email", reason: "toggle", skipped: 0, eligible: 0 };
    race.heartbeat.mockClear();
    await expectRun(500, { heartbeat: 0 });
    expect(race.alerts).toHaveBeenLastCalledWith(expect.objectContaining({ safeDetails: expect.objectContaining({ coverage_unconfirmed: true }) }));
    await expectRun(200, { heartbeat: 1 });
  });
  it("#995 a definite fake email failure preserves its counted result and subsequent work", async () => {
    race.send.mockResolvedValueOnce({ ok: false, error: "synthetic refusal" } as never);
    const response = await expectRun(200);
    expect((await response.json()).reminder_24h).toMatchObject({ attempted: 1, failed: 1, succeeded: 0 });
    expect(race.record).toHaveBeenCalledWith(expect.anything(), APPT_1, "reminder_24h", false);
  });
  it.each(["db_error", "timeout"] as const)("16:15 incident signature: first-page %s fails before any claim/SDK and a later healthy fake run recovers without resets", async (failure) => {
    race.incidentRead = failure;
    const pending = run();
    if (failure === "timeout") await vi.advanceTimersByTimeAsync(2250);
    const response = await pending;
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual(CRON_FAILED);
    expect(race.alerts).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      event: "cron_route_failed", severity: "critical",
      message: "Reminder scan incomplete. Check scheduler progress before retrying work.",
      safeDetails: { reason: "read_or_handler", candidates_scanned: 0, candidate_queries: failure === "timeout" ? 2 : 1, attempted: 0, coverage_unconfirmed: false,
        ...(failure === "timeout" ? { read_timeouts: 2, read_retries: 1, read_retry_recovered: false } : {}),
        failure_stage: "read", failure_category: failure === "timeout" ? "read_timeout" : "rejected_query",
        ...(failure === "db_error" ? { sql_state: "42703" } : {}),
      },
    }));
    expect(race.pages).toHaveLength(failure === "timeout" ? 2 : 1);
    expectCalls({ claim: 0, send: 0, smsSend: 0, record: 0, heartbeat: 0 });
    expect(race.store.has("reminder_scan:v1:checkpoint:email24h")).toBe(false);
    expect(race.store.has("reminder_scan:v1:lock")).toBe(false);
    expectNoLeak();
    race.incidentRead = "none";
    await expectRun(200, { claim: 1, send: 1, heartbeat: 1 });
    expect(race.alerts).toHaveBeenCalledTimes(1);
  });
  it("16:15 incident ambiguity: a first-row handler can throw after fake acceptance with the same zero-attempt aggregate", async () => {
    race.record.mockRejectedValueOnce(Object.assign(new Error("SYNTHETIC_PRIVATE settlement transport exception"), { code: "40001" }));
    await expectRun(500, { claim: 1, send: 1, record: 1, heartbeat: 0 });
    expect(race.alerts).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      event: "cron_route_failed", severity: "critical",
      safeDetails: { reason: "read_or_handler", candidates_scanned: 0, candidate_queries: 1, attempted: 0, coverage_unconfirmed: false,
        failure_stage: "handler", failure_category: "handler_error", sql_state: "40001",
      },
    }));
    expectNoLeak();
    expect(race.store.has("reminder_scan:v1:checkpoint:email24h")).toBe(false);
  });
  it.each(["PGRST200", "SYNTHETIC_PRIVATE", "42703 private suffix"])("incident diagnostics withhold non-allowlisted SQLSTATE %s", async (code) => {
    race.incidentRead = "db_error"; race.incidentSqlState = code;
    await expectRun(500, { claim: 0, heartbeat: 0 });
    expectAlertDetails({ failure_stage: "read", failure_category: "rejected_query" });
    const details = race.alerts.mock.calls[0] as unknown as [{ safeDetails: Record<string, unknown> }];
    expect(details[0].safeDetails).not.toHaveProperty("sql_state");
    expectNoLeak(code);
  });
  it.each(["read", "rotation", "timedOut"] as const)("Privacy incident diagnostics contain hostile %s classification without raw outer-route alerts", async (boundary) => {
    const hostile = new Proxy({}, { getPrototypeOf() { throw new Error("SYNTHETIC_PRIVATE getPrototypeOf classifier failure"); } });
    if (boundary === "rotation") race.incidentCoordinationError = hostile;
    else {
      race.incidentRead = "throw";
      race.incidentThrown = boundary === "read" ? hostile : Object.defineProperty(new ReminderScanReadFailure(undefined, false), "timedOut", {
        get() { throw new Error("SYNTHETIC_PRIVATE timedOut classifier failure"); },
      });
    }
    await expectRun(500, { claim: 0, send: 0, smsSend: 0, heartbeat: 0 });
    expectNoLeak();
    expect(race.alerts).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: "Reminder scan incomplete. Check scheduler progress before retrying work.",
      safeDetails: expect.objectContaining({ reason: "read_or_handler", candidates_scanned: 0, attempted: 0,
        candidate_queries: boundary === "rotation" ? 0 : 1,
        failure_stage: boundary === "rotation" ? "rotation" : "read",
        failure_category: boundary === "rotation" ? "coordination_error" : "rejected_query",
      }),
    }));
  });
  it.each(["admin", "origin", "heartbeat"] as const)("MSG007 outer catch contains hostile %s rejection with fixed diagnostics", async (boundary) => {
    const inspected = vi.fn(() => { throw new Error("SYNTHETIC_PRIVATE rejection inspected"); });
    const hostile = new Proxy({}, { getPrototypeOf: inspected, get: inspected });
    if (boundary === "admin") race.setupThrown = hostile;
    else if (boundary === "origin") race.originThrown = hostile;
    else race.heartbeat.mockRejectedValueOnce(hostile);
    const sent = boundary === "heartbeat" ? 1 : 0;
    const response = await expectRun(500, { claim: sent, send: sent, smsSend: 0, heartbeat: sent });
    expect(await response.json()).toEqual(CRON_FAILED);
    expect(inspected).not.toHaveBeenCalled();
    expect(race.alerts).toHaveBeenCalledExactlyOnceWith({
      severity: "critical", event: "cron_route_failed",
      message: "Reminder run failed. Check scheduler progress before retrying work.",
      route: "/api/cron/appointment-reminders",
      safeDetails: { duration_ms: expect.any(Number),
        failure_stage: boundary === "heartbeat" ? "heartbeat" : "setup",
        failure_category: boundary === "heartbeat" ? "heartbeat_failed" : "setup_failed" },
    });
    expectNoLeak();
  });
  it.each(["admin", "heartbeat"] as const)("MSG007 outer catch preserves 500 when %s diagnostic writer rejects", async (boundary) => {
    if (boundary === "admin") race.setupThrown = new Error("SYNTHETIC_PRIVATE admin setup");
    else race.heartbeat.mockRejectedValueOnce(new Error("SYNTHETIC_PRIVATE heartbeat"));
    race.alerts.mockRejectedValueOnce(new Error("SYNTHETIC_PRIVATE alert writer"));
    const response = await expectRun(500);
    expect(await response.json()).toEqual(CRON_FAILED);
    expect(race.alerts).toHaveBeenCalledTimes(1);
    expectNoLeak();
  });
  it.each([false, true])("bounded READ retry retains recovered timeout observation; writer rejects=%s", async (writerRejects) => {
    race.incidentRead = "timeout_once";
    if (writerRejects) race.alerts.mockRejectedValueOnce(new Error("SYNTHETIC_PRIVATE diagnostic writer"));
    const pending = run();
    await vi.advanceTimersByTimeAsync(1250);
    expect((await pending).status).toBe(200);
    expect(race.alerts).toHaveBeenCalledExactlyOnceWith({ severity: "warning", event: "reminder_read_timeout",
      message: "A reminder candidate read timed out before a bounded retry recovered. Check scheduler progress.",
      route: "/api/cron/appointment-reminders", safeDetails: { failure_stage: "read", failure_category: "read_timeout",
        read_timeouts: 1, read_retries: 1, read_retry_recovered: true, candidate_queries: 5 } });
    expectCalls({ claim: 1, send: 1, heartbeat: 1 });
    expectNoLeak();
  });
  it.each([
    ["email claim error", () => { race.claimRpcMode = "error"; }, 1],
    ["email claim throw", () => { race.claimRpcMode = "throw"; }, 1],
    ["email claim malformed", () => { race.claimRpcMode = "malformed"; }, 1],
    ["OPERATION database unavailable operation RPC (Codex P2, PR 1219)", () => { race.authority = "operation"; race.op.mockResolvedValue({ kind: "unavailable" }); }, 0],
  ] as const)("%s keeps the candidate unacknowledged, sends nothing and leaves the heartbeat unhealthy", async (_label, setup, claims) => {
    setup();
    await expectRun(500, { claimRpc: claims, send: 0, record: 0, heartbeat: 0 });
    const saved = checkpoint();
    if (saved) expect(saved.after).toBeNull();
    expectAlertDetails({ reason: "claim_unavailable", attempted: 0 });
    expectNoLeak();
  });
  it("an unavailable second claim preserves the already-handled prefix without acknowledging that row", async () => {
    race.backlog = { channel: "email", reason: "toggle", skipped: 0, eligible: 3 };
    race.claim.mockImplementationOnce(async () => { race.claimRpcMode = "error"; return true; });
    await expectRun(500, { claimRpc: 2, send: 1, record: 1, heartbeat: 0 });
    expect(checkpoint().after.id).toBe(APPT_1);
  });
});
describe("0247 compatibility: email authority dispatch", () => {
  const accepted = { kind: "dispatched", observation: { kind: "accepted", messageId: "m1" }, persistence: "recorded", projection: "current", attemptNumber: 1, intakeId: null };
  beforeEach(() => {
    race.authority = "operation";
    race.op.mockResolvedValue(accepted);
  });
  it.each([
    ["the operation authority serves the row", accepted, { attempted: 1, succeeded: 1, failed: 0 }, null],
    ["a held operation sends nothing and counts as skipped", { kind: "held" }, { attempted: 0, skipped: 1 }, null],
    ["an accepted send whose persistence is unconfirmed still alerts", { ...accepted, persistence: "unconfirmed" }, { attempted: 1, succeeded: 1 },
      "reminder_email_accounting_failed"],
  ] as const)("OPERATION database: %s, completing the pass with no legacy RPC and the probe at most once", async (_label, result, counts, alert) => {
    race.op.mockResolvedValue(result);
    const response = await expectRun(200, { op: 1, claimRpc: 0, record: 0, send: 0, heartbeat: 1 });
    expect(race.op).toHaveBeenCalledWith(expect.anything(), "synthetic-studio", APPT_1, "reminder_24h");
    expect((await response.json()).reminder_24h).toMatchObject(counts);
    expect(race.probe.mock.calls.length).toBeLessThanOrEqual(1);
    if (alert) expect(race.alerts).toHaveBeenCalledWith(expect.objectContaining({ event: alert }));
  });
  it("UNAVAILABLE (inconclusive probe): nothing is sent from either path, the run is incomplete, and an alert names it", async () => {
    race.authority = "unavailable";
    await expectRun(500, { claimRpc: 0, op: 0, send: 0 });
    expect(race.alerts).toHaveBeenCalledWith(expect.objectContaining({ event: "reminder_email_authority_unavailable" }));
  });
});
