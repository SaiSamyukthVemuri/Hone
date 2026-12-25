import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimRowV2 } from "../../../fixtures/reminder-claim-v2";
vi.mock("@/lib/intake/queries", async (original) => ({ ...(await original<typeof import("@/lib/intake/queries")>()), stampIntakeLinkIssued: async (_a: unknown, id: string) => { h.state.stampedIntakes.push(id); } }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: h.state.phoneSuppressed }) }));
const h = vi.hoisted(() => {
  const START = "2026-10-09T17:00:00.000Z";
  type ClientRow = {
    name: string;
    email: string | null;
    pending_email: string | null;
    phone: string | null;
    sms_consent_at: string | null;
    sms_opted_out_at: string | null;
    archived_at: string | null;
  };
  const freshClient = (): ClientRow => ({
    name: "Client",
    email: "client@example.test",
    pending_email: null,
    phone: "604-555-0199",
    sms_consent_at: "2026-09-01T00:00:00Z",
    sms_opted_out_at: null,
    archived_at: null,
  });
  const state = {
    reminderPractitionerNames: [] as Array<string | null>,
    client: freshClient(),
    archiveAfterDiscovery: false,
    archiveAfterClaim: false,
    discovered: false,
    crowd: [] as Array<{ id: string; starts_at: string; archived: boolean; fallbackOnly?: boolean; closed?: boolean }>,
    queries: 0,
    emailSent: new Set<string>(),
    smsSentAt: new Set<string>(),
    emailSends: [] as string[],
    emailClaims: [] as string[],
    emailReleases: [] as Array<{ id: string; ok: boolean }>,
    emailResults: [] as Array<{ id: string; ok: boolean }>,
    rpcs: [] as string[],
    markArgs: [] as Array<Record<string, unknown> | undefined>,
    due24: null as string | null,
    due24For: null as string | null,
    lostClaims: new Set<string>(),
    forceQuietSkip: false,
    phoneSuppressed: false,
    noSender: false,
    ruleUnread: false,
    limitRefusal: null as string | null,
    ledgerPurposes: ["appointment_confirmations", "appointment_reminders"],
    windowClosesAtDispatch: false,
    dispatchDenied: false,
    prefs: [] as Array<{ reminder: string; enabled: boolean }>,
    prefsReads: 0,
    handoverReads: 0,
    forceQuietWait: false,
    failOn: null as null | "due_read" | "handover_read" | "handover_stamp" | "preferences" | "throw" | "refused_read",
    stampFailuresLeft: 0,
    heartbeats: 0,
    refused: [] as string[],
    openIntake: false,
    stampedIntakes: [] as string[],
    confirmations: [] as Array<Record<string, unknown>>,
    alerts: [] as Array<{ event: string; severity: string; safeDetails?: Record<string, unknown> }>,
    freshClient,
  };
  const APPT = {
    id: "00000000-0000-4000-8000-000000000001",
    studio_id: "studio-1",
    client_id: "client-1",
    status: "confirmed",
    starts_at: START,
    reminder_24h_send_attempts: 0,
    reminder_2h_send_attempts: 0,
    sms_reminder_24h_send_attempts: 0,
    sms_reminder_2h_send_attempts: 0,
    service: { name: "Consultation", default_duration_minutes: 30, pre_care_instructions: null },
    studio: {
      id: "studio-1",
      name: "Willow",
      timezone: "America/Vancouver",
      send_confirmation_sms: false,
      send_24h_reminders: true,
      send_2h_reminders: false,
      send_24h_sms_reminders: true,
      send_2h_sms_reminders: false,
      reminder_24h_email_fallback: true,
      reminder_2h_email_fallback: false,
      confirmation_email_fallback: false,
      send_intake_reminders: false,
      show_treatment_time_to_clients: false,
    },
    practitioner: null,
  };
  function embeddedClient(select: string) {
    const m = /client:clients(?:!inner)?\(([^)]*)\)/.exec(select);
    if (!m) return undefined;
    const cols = m[1]!.split(",").map((c) => c.trim()).filter(Boolean);
    const out: Record<string, unknown> = {};
    for (const c of cols) out[c] = (state.client as Record<string, unknown>)[c];
    return out;
  }
  type Filter = [op: string, column: string, value: unknown];
  function query(table: string) {
    const filters: Filter[] = [];
    let select = "";
    let orClause = "";
    let limitN = 1000;
    const hasIs = (col: string) => filters.some(([op, c]) => op === "is" && c === col);
    const realRowPasses = () =>
      filters.every(([op, c, v]) => {
        if (c.startsWith("client.") && v === null && (op === "is" || op === "not")) {
          const present = (state.client as Record<string, unknown>)[c.slice(7)] != null;
          return op === "is" ? !present : present;
        }
        if (c !== "starts_at" || typeof v !== "string") return true;
        const at = Date.parse(APPT.starts_at);
        const bound = Date.parse(v);
        return op === "gte" ? at >= bound : op === "lte" ? at <= bound : op === "gt" ? at > bound : op === "lt" ? at < bound : true;
      });
    const rowFor = (r: { id: string; starts_at: string; archived: boolean; real: boolean; closed?: boolean }, cl: Record<string, unknown> | undefined) => ({
      ...APPT,
      id: r.id,
      starts_at: r.starts_at,
      ...(r.closed ? { studio: { ...APPT.studio, hone_closed_at: "2026-10-01T10:00:00Z" } } : {}),
      sms_reminder_24h_fallback_due_at: state.due24,
      sms_reminder_24h_fallback_starts_at: r.real ? state.due24For : state.due24 ? r.starts_at : null,
      sms_reminder_24h_sent_at: state.smsSentAt.has(r.id) ? "2026-10-08T17:00:00.000Z" : null,
      ...(cl ? { client: r.real ? cl : { ...cl, archived_at: r.archived ? "2026-01-01T00:00:00Z" : null } } : {}),
    });
    const answer = () => {
      if (table === "studios") return { data: [{ id: "synthetic-studio", timezone: "America/Vancouver" }], error: null };
      if (table === "client_reminder_preferences") {
        state.prefsReads += 1;
        if (state.failOn === "preferences") return { data: null, error: { code: "57014" } };
        return { data: state.prefs, error: null };
      }
      if (table !== "appointments") return { data: [], error: null };
      const wants =
        hasIs("reminder_24h_sent_at") ? "email24" : hasIs("sms_reminder_24h_sent_at") ? "sms24" : null;
      if (!wants) return { data: [], error: null };
      state.queries += 1;
      const filtersArchived = filters.some(([op, c, v]) => op === "is" && c === "client.archived_at" && v === null);
      const rows: Array<{ id: string; starts_at: string; archived: boolean; real: boolean; closed?: boolean }> = [];
      const filtersClosed = filters.some(([op, c, v]) => op === "is" && c === "studio.hone_closed_at" && v === null);
      const fallbackRead = filters.some(([op, c]) => op === "not" && c === "sms_reminder_24h_fallback_due_at");
      const handoverRead = filters.some(([op, c]) => op === "eq" && c === "sms_reminder_24h_send_attempts");
      if (fallbackRead && state.failOn === "throw") throw new Error("connection reset");
      if ((fallbackRead && state.failOn === "due_read") || (handoverRead && state.failOn === "handover_read")) return { data: null, error: { code: "57014" } };
      if (handoverRead) {
        if (state.emailSent.has(APPT.id) || state.smsSentAt.has(APPT.id) || !realRowPasses()) return { data: [], error: null };
        state.handoverReads += 1;
        return { data: [rowFor({ id: APPT.id, starts_at: APPT.starts_at, archived: false, real: true }, embeddedClient(select))], error: null };
      }
      if (wants === "email24") {
        for (const c of state.crowd) if (fallbackRead || !c.fallbackOnly) rows.push({ ...c, real: false });
      }
      if (fallbackRead && (!state.due24 || state.emailSent.has(APPT.id))) return { data: [], error: null };
      const already = wants === "email24" ? state.emailSent.has(APPT.id) : state.smsSentAt.has(APPT.id);
      if (!already) rows.push({ id: APPT.id, starts_at: APPT.starts_at, archived: !!state.client.archived_at, real: true });
      let out = rows.filter((r) => !(filtersArchived && r.archived) && !(filtersClosed && r.closed) && (!r.real || realRowPasses()));
      out.sort((x, y) => (x.starts_at === y.starts_at ? x.id.localeCompare(y.id) : x.starts_at.localeCompare(y.starts_at)));
      const m = /starts_at\.gt\.\"([^\"]+)\",and\(starts_at\.eq\.\"[^\"]+\",id\.gt\.\"([^\"]+)\"\)/.exec(orClause);
      if (m) out = out.filter((r) => r.starts_at > m[1]! || (r.starts_at === m[1] && r.id > m[2]!));
      out = out.slice(0, limitN);
      if (out.length) state.discovered = true;
      const cl = embeddedClient(select);
      return { data: out.map((r) => rowFor(r, cl)), error: null };
    };
    const b: Record<string, unknown> = {};
    b.select = (s: string) => {
      select = s;
      return b;
    };
    for (const m of ["order", "abortSignal", "filter", "range"]) b[m] = () => b;
    b.not = (column: string, operator: string, value: unknown) => {
      filters.push(["not", column, value]);
      void operator;
      return b;
    };
    b.limit = (n: number) => {
      limitN = n;
      return b;
    };
    b.or = (c: string) => {
      orClause = c;
      return b;
    };
    for (const op of ["eq", "is", "lt", "gt", "gte", "lte"]) {
      b[op] = (column: string, value: unknown) => {
        filters.push([op, column, value]);
        return b;
      };
    }
    b.maybeSingle = () => {
      if (select.includes("studio:studios!inner(*)")) return Promise.resolve({ data: rowFor({ id: APPT.id, starts_at: APPT.starts_at, archived: false, real: true }, embeddedClient(select)), error: null });
      if (state.discovered && state.archiveAfterDiscovery) {
        state.client.archived_at = "2026-10-09T12:00:00Z";
        state.archiveAfterDiscovery = false;
      }
      if (table === "client_intake_forms" && state.openIntake) return Promise.resolve({ data: { id: "intake-1", status: "in_progress" }, error: null });
      if (table === "clients" || table === "studios") {
        const src = (table === "clients" ? state.client : APPT.studio) as Record<string, unknown>;
        const cols = select.split(",").map((c) => c.trim()).filter(Boolean);
        const row: Record<string, unknown> = {};
        for (const c of cols) row[c] = src[c];
        return Promise.resolve({ data: row, error: null });
      }
      const cl = embeddedClient(select);
      return Promise.resolve({
        data: {
          status: APPT.status,
          starts_at: APPT.starts_at,
          reminder_24h_sent_at: state.emailSent.has(APPT.id) ? "2026-10-08T16:00:00.000Z" : null,
          reminder_2h_sent_at: null,
          client_id: APPT.client_id,
          studio: {
            send_24h_sms_reminders: APPT.studio.send_24h_sms_reminders,
            send_2h_sms_reminders: APPT.studio.send_2h_sms_reminders,
          },
          ...(cl ? { client: cl } : {}),
        },
        error: null,
      });
    };
    b.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(answer()).then(resolve, reject);
    return b;
  }
  const admin = {
    from: (table: string) => query(table),
    rpc: (fn: string, args?: Record<string, unknown>) => {
      state.rpcs.push(fn);
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      if (fn === "appointment_reminder_claim_is_current") return Promise.resolve({ data: true, error: null });
      if (fn === "claim_appointment_reminder_v2") {
        if (args?.p_channel === "sms") APPT.sms_reminder_24h_send_attempts += 1;
        return Promise.resolve({ data: [claimRowV2({ result: "claimed", starts_at: APPT.starts_at })], error: null });
      }
      // Constraint: once HON-93 and the 0410 ledger reach the send path, a text needs an approved sender and ledger consent.
      if (fn === "resolve_approved_studio_sms_sender") {
        if (state.noSender) return Promise.resolve({ data: [], error: null });
        return Promise.resolve({ data: [{ messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+15550001111" }], error: null });
      }
      if (fn === "shared_texting_state") {
        return Promise.resolve(state.ruleUnread ? { data: null, error: { code: "57014" } } : { data: [{ state: "not_open", by_itself: false }], error: null });
      }
      if (fn === "sms_send_permission_facts") {
        const purposes = state.ledgerPurposes;
        return Promise.resolve({ data: { phone: args?.p_phone ?? null, purposes, unworded_consent: false, keywords: [] }, error: null });
      }
      if (fn === "begin_appointment_sms_message") {
        return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
      }
      if (fn === "mark_reminder_email_fallback_due") {
        state.markArgs.push(args);
        if (state.stampFailuresLeft > 0) {
          state.stampFailuresLeft -= 1;
          return Promise.resolve({ data: null, error: { code: "57014" } });
        }
        if (state.failOn === "handover_stamp") return Promise.resolve({ data: null, error: { code: "57014" } });
        const fresh = args?.p_starts_at === APPT.starts_at && state.due24For !== APPT.starts_at;
        if (fresh) {
          state.due24 = new Date().toISOString();
          state.due24For = APPT.starts_at;
        }
        return Promise.resolve({ data: fresh, error: null });
      }
      if (fn === "take_refused_text_fallbacks") {
        if (state.failOn === "refused_read") return Promise.resolve({ data: null, error: { code: "57014" } });
        return Promise.resolve({ data: state.refused.filter((id) => !state.emailSent.has(id)).map((appointment_id) => ({ appointment_id })), error: null });
      }
      if (fn === "settle_sms_message") {
        state.smsSentAt.add(APPT.id);
        return Promise.resolve({ data: "settled", error: null });
      }
      void args;
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { state, admin, APPT, START };
});
vi.mock("@/lib/cron/reminder-scan-coordinator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cron/reminder-scan-coordinator")>();
  return { ...actual, createUpstashReminderScanCoordinator: () => ({
    acquire: async () => "offline-fixture", rotation: async () => ({ version: 1 as const, next: "email24h" as const, known: [] }),
    checkpoint: async () => null, renew: async () => true, save: async () => true, release: async () => undefined,
  }) };
});
vi.mock("@/lib/sms/twilio", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sms/twilio")>();
  const sendSmsSafely: typeof actual.sendSmsSafely = async (params) =>
    h.state.limitRefusal ? { ok: false, error: h.state.limitRefusal, retryable: h.state.limitRefusal === "texting_limit_not_read", attempt: "none" } : actual.sendSmsSafely(params);
  return { ...actual, sendSmsSafely };
});
vi.mock("@/lib/sms/reminder-quiet-hours", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sms/reminder-quiet-hours")>();
  return {
    ...actual,
    decideReminderSend: (...args: Parameters<typeof actual.decideReminderSend>) =>
      h.state.forceQuietSkip ? { action: "skip" as const, reason: "no_allowed_time_left" as const, log: false, plan: null }
        : h.state.forceQuietWait ? { action: "wait" as const, plan: actual.planReminderSend(args[0], args[1], args[2])! }
          : actual.decideReminderSend(...args),
    reminderDispatchAllowed: (...args: Parameters<typeof actual.reminderDispatchAllowed>) => {
      if (h.state.windowClosesAtDispatch) {
        h.state.forceQuietSkip = true;
        return false;
      }
      return h.state.dispatchDenied ? false : actual.reminderDispatchAllowed(...args);
    },
  };
});
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => h.admin }));
vi.mock("@/lib/email/reminder-authority-mode", () => ({ detectReminderAuthorityMode: async () => "legacy" }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: async () => { h.state.heartbeats += 1; } }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: (typeof h.state.alerts)[number]) => { h.state.alerts.push(a); } }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.care" }));
vi.mock("@/lib/reminders/appointment-reminder-claim", async (importOriginal) => (await import("../../../fixtures/reminder-claim-v2")).legacyEmailClaimAdapter(importOriginal as never));
vi.mock("@/lib/email/send-appointment", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email/send-appointment")>();
  return {
    ...actual,
    claimEmailSendOutcome: async (_a: unknown, id: string) => {
      if (h.state.emailClaims.includes(id) || h.state.lostClaims.has(id)) return "lost";
      h.state.emailClaims.push(id);
      if (h.state.archiveAfterClaim) h.state.client.archived_at = "2026-10-09T12:00:00Z";
      return "claimed";
    },
    recordEmailResult: async (_a: unknown, id: string, _t: string, ok: boolean) => {
      h.state.emailResults.push({ id, ok });
      h.state.emailClaims = h.state.emailClaims.filter((c) => c !== id);
      if (ok) h.state.emailSent.add(id);
      else h.state.emailReleases.push({ id, ok });
    },
    sendBookingConfirmationToClient: async (p: Record<string, unknown>) => { h.state.confirmations.push(p); return { ok: true }; },
    send24hReminderToClient: async (p: { clientEmail: string; practitionerDisplayName: string | null }) => {
      h.state.emailSends.push(p.clientEmail);
      h.state.reminderPractitionerNames.push(p.practitionerDisplayName);
      return { ok: true };
    },
    send2hReminderToClient: async (p: { clientEmail: string }) => {
      h.state.emailSends.push(p.clientEmail);
      return { ok: true };
    },
  };
});
import { GET } from "@/app/api/cron/appointment-reminders/route";
const ENV_KEYS = ["APPOINTMENT_SIGNING_SECRET", "INTAKE_SIGNING_SECRET", "VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "NEXT_PUBLIC_APP_URL"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-08T17:00:00.000Z"));
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.VERCEL_ENV;
  process.env.APPOINTMENT_SIGNING_SECRET = "s".repeat(48);
  process.env.INTAKE_SIGNING_SECRET = "i".repeat(48);
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  const s = h.state;
  s.client = s.freshClient();
  s.archiveAfterDiscovery = false;
  s.archiveAfterClaim = false;
  s.discovered = false;
  s.crowd = [];
  s.queries = 0;
  s.emailSent = new Set();
  s.smsSentAt = new Set();
  s.emailSends = [];
  s.reminderPractitionerNames = [];
  (h.APPT as { practitioner: unknown }).practitioner = null;
  s.emailClaims = [];
  s.emailReleases = [];
  s.emailResults = [];
  s.rpcs = [];
  s.markArgs = [];
  s.due24 = null;
  s.due24For = null;
  s.lostClaims = new Set();
  s.forceQuietSkip = false;
  s.phoneSuppressed = false;
  s.noSender = false;
  s.ruleUnread = false;
  s.ledgerPurposes = ["appointment_confirmations", "appointment_reminders"];
  s.windowClosesAtDispatch = false;
  s.dispatchDenied = false;
  s.prefs = [];
  s.prefsReads = 0;
  s.handoverReads = 0;
  s.forceQuietWait = false;
  s.failOn = null;
  s.stampFailuresLeft = 0;
  s.heartbeats = 0;
  s.alerts = [];
  s.refused = [];
  s.openIntake = false;
  s.stampedIntakes = [];
  s.confirmations = [];
  h.APPT.studio.confirmation_email_fallback = false;
  h.APPT.studio.send_confirmation_sms = false;
  (h.APPT.studio as Record<string, unknown>).send_confirmation_emails = true;
  h.APPT.starts_at = h.START;
  h.APPT.sms_reminder_24h_send_attempts = 0;
  h.APPT.studio.reminder_24h_email_fallback = true;
  fetchMock = vi.fn(() =>
    Promise.resolve(new Response(JSON.stringify({ sid: `SM${"3c".repeat(16)}` }), { status: 201 })),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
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
async function run() {
  const res = await GET(new Request("https://hone.care/api/cron/appointment-reminders"));
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, Record<string, number>>;
}
const NO_COUNTRY_CODE = "1234-5678";

describe("text, or email if the text can't be sent (24h reminder)", () => {
  it("a text the provider accepts means no email, on this run or the next", async () => {
    await run();
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.state.emailSends).toEqual([]);
    expect(h.state.rpcs).not.toContain("mark_reminder_email_fallback_due");
  });

  it("a text refused before handoff stamps the fallback and the email goes exactly once", async () => {
    h.state.client.phone = NO_COUNTRY_CODE;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.rpcs).toContain("mark_reminder_email_fallback_due");
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("a client who never agreed to texts gets the email at once, with no stamp", async () => {
    h.state.client.sms_consent_at = null;
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(h.state.rpcs).not.toContain("mark_reminder_email_fallback_due");
  });

  it("control: with the fallback off the studio gets today's behaviour, email and text", async () => {
    h.APPT.studio.reminder_24h_email_fallback = false;
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Codex findings on #2330", () => {
  const crowdAhead = (n: number, archived: boolean) =>
    Array.from({ length: n }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, "0")}`,
      starts_at: "2026-10-09T16:00:00.000Z",
      archived,
    }));

  it("archived clients' stamped rows do not crowd a due fallback email off the page", async () => {
    h.state.client.phone = NO_COUNTRY_CODE;
    h.state.crowd = crowdAhead(60, true);
    await run();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailClaims.concat([...h.state.emailSent])).toContain(h.APPT.id);
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("stamped rows outside the reminder window whose email another run holds do not starve later rows", async () => {
    h.state.client.phone = NO_COUNTRY_CODE;
    h.state.crowd = crowdAhead(60, false).map((c) => ({ ...c, starts_at: "2026-10-08T19:00:00.000Z", fallbackOnly: true }));
    for (const c of h.state.crowd) h.state.lostClaims.add(c.id);
    await run();
    expect(h.state.emailSent.has(h.APPT.id)).toBe(true);
  });

  it("the fallback stamp is bound to the start time the run evaluated", async () => {
    h.state.client.phone = NO_COUNTRY_CODE;
    await run();
    expect(h.state.markArgs).toEqual([{ p_appointment_id: h.APPT.id, p_kind: "24h", p_starts_at: h.APPT.starts_at }]);
  });

  it("a text refused for an unsupported destination falls back to email", async () => {
    h.state.client.phone = "+44 7700 900123";
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it.each(["texting_limit_reached", "texting_limit_not_read"])("a reminder that no longer fits the texting limit (%s) goes by email, once, and never by text later", async (error) => {
    h.state.limitRefusal = error;
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    h.state.limitRefusal = null;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("control: a text the provider refused after being asked never releases the email", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ code: 21211 }), { status: 400 })));
    await run();
    expect(fetchMock).toHaveBeenCalled();
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });

  it("a client who opts out after the text was sent gets no email as well", async () => {
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    h.state.client.sms_opted_out_at = "2026-10-08T17:30:00.000Z";
    await run();
    expect(h.state.emailSends).toEqual([]);
  });
});

describe("Codex finding: a text the provider was already asked about", () => {
  it("quiet-hours expiry after an earlier provider attempt releases no email", async () => {
    h.APPT.sms_reminder_24h_send_attempts = 1;
    h.state.forceQuietSkip = true;
    await run();
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });

  it("control: quiet-hours expiry with no earlier attempt hands over to email", async () => {
    h.state.forceQuietSkip = true;
    await run();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("an opt-out after the provider refused an earlier text releases no email", async () => {
    h.APPT.sms_reminder_24h_send_attempts = 1;
    h.state.client.sms_opted_out_at = "2026-10-08T16:00:00.000Z";
    await run();
    expect(h.state.emailSends).toEqual([]);
  });
});

describe("Codex finding: a later refusal after the provider was already asked", () => {
  it("a phone-wide STOP found on a retry after an earlier provider attempt releases no email", async () => {
    h.APPT.sms_reminder_24h_send_attempts = 1;
    h.state.phoneSuppressed = true;
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });

  it("a pre-provider error on a retry after an earlier provider attempt releases no email", async () => {
    h.APPT.sms_reminder_24h_send_attempts = 1;
    h.state.client.phone = "+44 7700 900123";
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });

  it("control: a phone-wide STOP with no earlier attempt hands over to email", async () => {
    h.state.phoneSuppressed = true;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });
});

describe("a text refused before the provider always leaves the client an email", () => {
  it("a studio with no sending number: the client who agreed to texts gets the email, once", async () => {
    h.state.noSender = true;
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });
  it("an agreement that does not cover reminders: the client gets the email, once", async () => {
    h.state.ledgerPurposes = ["appointment_confirmations"];
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });
  it("control: with an earlier provider attempt, a missing number releases no email", async () => {
    h.APPT.sms_reminder_24h_send_attempts = 1;
    h.state.noSender = true;
    await run();
    expect(h.state.emailSends).toEqual([]);
  });
});

describe("Codex finding: a quiet-hours deferral never reached the provider", () => {
  it("a claim deferred as the sending window closes hands over to email", async () => {
    h.state.windowClosesAtDispatch = true;
    await run();
    h.state.windowClosesAtDispatch = false;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("control: a deferral while the window can still send stamps nothing and sends no email", async () => {
    h.state.dispatchDenied = true;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });

  it("control: a deferral after an earlier provider attempt releases no email", async () => {
    h.APPT.sms_reminder_24h_send_attempts = 1;
    h.state.windowClosesAtDispatch = true;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });
});

describe("Codex finding: a text after the fallback email already went", () => {
  it("a client who consents to texts after the email went gets no text for the same reminder", async () => {
    h.state.client.sms_consent_at = null;
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    h.state.client.sms_consent_at = "2026-10-08T17:10:00.000Z";
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("control: with the fallback off a late consent still gets the text the studio chose", async () => {
    h.APPT.studio.reminder_24h_email_fallback = false;
    h.state.client.sms_consent_at = null;
    await run();
    h.state.client.sms_consent_at = "2026-10-08T17:10:00.000Z";
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Codex finding: a text opt-out after the email window closed", () => {
  const closedWindow = () => {
    h.APPT.starts_at = "2026-10-09T14:00:00.000Z";
    vi.setSystemTime(new Date("2026-10-08T15:30:00.000Z"));
  };

  it("the rule for the shared number can't be read: nothing goes in that run, and the next run sends the text", async () => {
    closedWindow();
    h.state.noSender = h.state.ruleUnread = true;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect([h.state.due24, h.state.emailSends]).toEqual([null, []]);
    h.state.noSender = h.state.ruleUnread = false;
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.state.emailSends).toEqual([]);
  });

  it("the rule still can't be read when the time for the text is over: the email goes, once, and no text", async () => {
    closedWindow();
    h.state.noSender = h.state.ruleUnread = true;
    await run();
    expect(h.state.emailSends).toEqual([]);
    vi.setSystemTime(new Date("2026-10-08T18:05:00.000Z"));
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("a client who opts out of texts after the held email's window closed gets the email instead", async () => {
    closedWindow();
    h.state.client.sms_opted_out_at = "2026-10-08T15:15:00.000Z";
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("control: a client who still takes texts gets the text and no email", async () => {
    closedWindow();
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });

  it("control: a client who still takes texts, waiting on quiet hours, gets no email", async () => {
    closedWindow();
    h.state.forceQuietWait = true;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).toBeNull();
    expect(h.state.emailSends).toEqual([]);
  });

  it("control: a client without text consent whose text is due before the email window opens waits for the normal email", async () => {
    h.APPT.starts_at = "2026-10-10T05:00:00.000Z";
    vi.setSystemTime(new Date("2026-10-09T02:00:00.000Z"));
    h.state.client.sms_consent_at = null;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.rpcs).not.toContain("mark_reminder_email_fallback_due");
    expect(h.state.emailSends).toEqual([]);
  });

  it("control: a client who opted out of texts and turned email reminders off gets nothing", async () => {
    closedWindow();
    h.state.client.sms_opted_out_at = "2026-10-08T15:15:00.000Z";
    h.state.prefs = [{ reminder: "email_24h", enabled: false }];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual([]);
  });
});

describe("studio channel mode composed with the client's own reminder choices", () => {
  it("a client who turned text reminders off gets the email instead, and no text", async () => {
    h.state.prefs = [{ reminder: "sms_24h", enabled: false }];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("a client who turned email reminders off gets no fallback email when the text is refused", async () => {
    h.state.prefs = [{ reminder: "email_24h", enabled: false }];
    h.state.client.phone = NO_COUNTRY_CODE;
    await run();
    await run();
    expect(h.state.emailSends).toEqual([]);
  });

  it("a client who turned email reminders off still gets the text the studio mode chose", async () => {
    h.state.prefs = [{ reminder: "email_24h", enabled: false }];
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.state.emailSends).toEqual([]);
  });

  it("a text already sent stays the only reminder after the client turns texts off", async () => {
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    h.state.prefs = [{ reminder: "sms_24h", enabled: false }];
    await run();
    expect(h.state.emailSends).toEqual([]);
  });

  it("control: a studio without the fallback sends email and text as today, under the client's choices", async () => {
    h.APPT.studio.reminder_24h_email_fallback = false;
    await run();
    expect(h.state.prefsReads).toBeGreaterThan(0);
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Kappa composition: first-visit clients reminded at their pending address", () => {
  it("a refused text falls back to the pending address of a first-visit client", async () => {
    h.state.client.email = null;
    h.state.client.pending_email = "first@example.test";
    h.state.client.phone = NO_COUNTRY_CODE;
    await run();
    expect(h.state.due24).not.toBeNull();
    expect(h.state.emailSends).toEqual(["first@example.test"]);
  });
});

describe("a fallback stamped for an earlier start time", () => {
  const OLD_START = "2026-10-10T17:00:00.000Z";

  it("after a move, the new-time reminder goes by text, once, with no email", async () => {
    h.state.due24 = "2026-10-09T17:05:00.000Z";
    h.state.due24For = OLD_START;
    await run();
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(h.state.emailSends).toEqual([]);
  });

  it("after a move, a text refused for the new time stamps again and the email goes once", async () => {
    h.state.due24 = "2026-10-09T17:05:00.000Z";
    h.state.due24For = OLD_START;
    h.state.client.phone = NO_COUNTRY_CODE;
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.due24For).toBe(h.APPT.starts_at);
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("moved back to the start the stamp was made for, the stamp counts again: email once, no text", async () => {
    h.state.due24 = "2026-10-08T16:00:00.000Z";
    h.state.due24For = h.APPT.starts_at;
    await run();
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });
});

describe("Codex finding: a run that could not finish the fallback work is not a healthy run", () => {
  const get = async () => GET(new Request("https://hone.care/api/cron/appointment-reminders"));
  const fallbackAlerts = () => h.state.alerts.filter((a) => a.event === "reminder_email_fallback_incomplete");
  const closedWindow = () => {
    h.APPT.starts_at = "2026-10-09T14:00:00.000Z";
    vi.setSystemTime(new Date("2026-10-08T15:30:00.000Z"));
  };

  it.each([
    ["the read of due fallback emails fails", "due_read", "due_read"],
    ["the read of due fallback emails throws", "throw", "pass_failed"],
  ] as const)("when %s, the run answers 500, keeps the old heartbeat and alerts", async (_n, failOn, reason) => {
    h.state.failOn = failOn;
    expect((await get()).status).toBe(500);
    expect(h.state.heartbeats).toBe(0);
    expect(fallbackAlerts()).toEqual([expect.objectContaining({ severity: "warning", safeDetails: { failure_reasons: [reason] } })]);
  });

  it("when the read of pending handovers fails, the run answers 500", async () => {
    closedWindow();
    h.state.failOn = "handover_read";
    expect((await get()).status).toBe(500);
    expect(h.state.heartbeats).toBe(0);
    expect(fallbackAlerts()[0]?.safeDetails).toEqual({ failure_reasons: ["handover_read"] });
  });

  it("when a refused text cannot be handed over to email, the run answers 500", async () => {
    h.state.client.phone = NO_COUNTRY_CODE;
    h.state.failOn = "handover_stamp";
    expect((await get()).status).toBe(500);
    expect(h.state.heartbeats).toBe(0);
    expect(fallbackAlerts()[0]?.safeDetails).toEqual({ failure_reasons: ["handover_stamp"] });
  });

  it("when the client's reminder choices cannot be read, nothing is sent and the run answers 500", async () => {
    h.state.failOn = "preferences";
    expect((await get()).status).toBe(500);
    expect(h.state.heartbeats).toBe(0);
    expect(h.state.emailSends).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("control: the next clean run sends the stamped email and refreshes the heartbeat", async () => {
    h.state.client.phone = NO_COUNTRY_CODE;
    h.state.failOn = "due_read";
    expect((await get()).status).toBe(500);
    expect(h.state.emailSends).toEqual([]);
    h.state.failOn = null;
    h.state.alerts = [];
    expect((await get()).status).toBe(200);
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(h.state.heartbeats).toBe(1);
    expect(fallbackAlerts()).toEqual([]);
  });
});

describe("Codex finding: a failed handover to email is not lost once the database recovers", () => {
  const get = async () => GET(new Request("https://hone.care/api/cron/appointment-reminders"));

  it("a number no text can reach is handed over before the claim, so the next run can still send the email", async () => {
    h.state.client.phone = "+44 7700 900123";
    h.state.failOn = "handover_stamp";
    expect((await get()).status).toBe(500);
    expect(h.state.rpcs).not.toContain("claim_appointment_reminder_v2");
    expect(h.state.emailSends).toEqual([]);
    h.state.failOn = null;
    expect((await get()).status).toBe(200);
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the same number still gets the email when the database recovers only after the email window closed", async () => {
    h.APPT.starts_at = "2026-10-09T14:00:00.000Z";
    vi.setSystemTime(new Date("2026-10-08T15:30:00.000Z"));
    h.state.client.phone = "+44 7700 900123";
    h.state.forceQuietWait = true;
    h.state.failOn = "handover_stamp";
    expect((await get()).status).toBe(500);
    h.state.failOn = null;
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a text refused after the claim is handed over again in the same run when the first stamp fails", async () => {
    delete process.env.TWILIO_ACCOUNT_SID;
    h.state.stampFailuresLeft = 1;
    await run();
    expect(h.state.rpcs).toContain("claim_appointment_reminder_v2");
    expect(h.state.markArgs).toHaveLength(2);
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(h.state.heartbeats).toBe(1);
  });

  it("control: a text the provider was asked about is never handed over by the retry", async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ code: 21211 }), { status: 400 })));
    h.state.stampFailuresLeft = 1;
    await run();
    await run();
    expect(h.state.markArgs).toEqual([]);
    expect(h.state.emailSends).toEqual([]);
  });
});

// Sam, 24 Dec 2026: a landline is only reported after the text was handed over (0623).
describe("a number that refuses texts for good", () => {
  const confirmations = () => { h.APPT.studio.confirmation_email_fallback = true; h.APPT.studio.send_confirmation_sms = true; h.state.refused = [h.APPT.id]; };
  it("asks on every run, and a studio that did not choose the fallback gets no email from it", async () => {
    h.state.refused = [h.APPT.id];
    await run();
    expect(h.state.rpcs).toContain("take_refused_text_fallbacks");
    expect(h.state.confirmations).toEqual([]);
  });
  it("emails the confirmation once, with the manage links and never the practitioner's email", async () => {
    confirmations();
    await run();
    await run();
    expect(h.state.confirmations).toHaveLength(1);
    expect(h.state.confirmations[0]).toMatchObject({ clientEmail: "client@example.test", practitionerDisplayName: null });
    expect(String(h.state.confirmations[0]!.cancellationUrl)).toMatch(/^https:\/\/hone\.care\/cancel\/.+/);
    expect(h.state.emailResults.filter((r) => r.ok)).toHaveLength(1);
  });
  it("carries the link to an intake form that is still open", async () => {
    confirmations();
    h.state.openIntake = true;
    await run();
    expect(String(h.state.confirmations[0]!.intakeUrl)).toContain("/intake/");
    expect(h.state.stampedIntakes).toEqual(["intake-1"]);
  });
  it.each([["archived", { archived_at: "2026-01-01T00:00:00Z" }], ["without an email", { email: null, pending_email: null }]])("sends nothing to a client who is %s", async (_n, over) => {
    confirmations();
    Object.assign(h.state.client, over);
    await run();
    expect(h.state.confirmations).toEqual([]);
  });
  it("a reminder it stamped as due goes by email in the same run, although the text was handed over", async () => {
    h.state.smsSentAt.add(h.APPT.id);
    h.state.due24 = "2026-10-08T17:00:00.000Z";
    h.state.due24For = h.START;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });
  it("a reminder it stamped as due stays unsent for a client who turned email reminders off", async () => {
    h.state.smsSentAt.add(h.APPT.id);
    h.state.due24 = "2026-10-08T17:00:00.000Z";
    h.state.due24For = h.START;
    h.state.prefs = [{ reminder: "email_24h", enabled: false }];
    await run();
    expect(h.state.emailSends).toEqual([]);
    expect(h.state.confirmations).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("while Hone has closed the studio the confirmation waits unclaimed, and it goes out once after the studio reopens", async () => {
    confirmations();
    const studio = h.APPT.studio as { hone_closed_at?: string | null };
    studio.hone_closed_at = "2026-10-01T10:00:00Z";
    try {
      await run();
      expect(h.state.confirmations).toEqual([]);
      expect(h.state.emailResults).toEqual([]);
      expect(h.state.heartbeats).toBe(1);
    } finally {
      studio.hone_closed_at = null;
    }
    await run();
    await run();
    expect(h.state.confirmations).toHaveLength(1);
  });
  it("the due emails of a closed studio, more than all pages hold, do not stop an open studio's email", async () => {
    h.state.client.phone = NO_COUNTRY_CODE;
    h.state.crowd = Array.from({ length: 201 }, (_, i) => ({ id: "00000000-0000-4000-9000-" + String(i).padStart(12, "0"), starts_at: "2026-10-08T19:00:00.000Z", archived: false, fallbackOnly: true, closed: true }));
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });
  it("while Hone has closed the studio a reminder due by email waits, and it goes out once after the studio reopens", async () => {
    h.state.smsSentAt.add(h.APPT.id);
    h.state.due24 = "2026-10-08T17:00:00.000Z";
    h.state.due24For = h.START;
    const studio = h.APPT.studio as { hone_closed_at?: string | null };
    studio.hone_closed_at = "2026-10-01T10:00:00Z";
    try {
      await run();
      expect(h.state.emailSends).toEqual([]);
    } finally {
      studio.hone_closed_at = null;
    }
    await run();
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("a read that fails is reported and never marks the run healthy", async () => {
    h.state.failOn = "refused_read";
    const res = await GET(new Request("https://hone.care/api/cron/appointment-reminders"));
    expect(res.status).toBe(500);
    expect(h.state.heartbeats).toBe(0);
    expect(h.state.alerts).toEqual([expect.objectContaining({ event: "reminder_email_fallback_incomplete", safeDetails: { failure_reasons: ["refused_read"] } })]);
  });
});
