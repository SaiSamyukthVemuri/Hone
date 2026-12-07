import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { permissionRpc } from "@/tests/lib/sms/helpers/permission-facts";

// The phone-wide STOP read has its own test (tests/lib/sms/appointment-sms-phone-wide-stop.test.ts). Here no number is on it.
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));

// ===========================================================================
// MSG-ARCH-01 - the reminder cron must not message an ARCHIVED client.
//
// Archival hides a client from the active directory, the portal and public
// booking; it does not cancel their booked visits, and the cron selected those
// visits without ever reading clients.archived_at. So an archived client was
// still emailed and texted.
//
// Criterion: no automatic client message (email or SMS) is sent to a client who
// is archived at SEND time, including one archived after the job discovered or
// claimed the row. An archived client is never recorded as sent, and a claim
// already taken is released through the existing record-a-failure path (the
// CASE 4 -> 5 accounting). Consent, STOP and suppression are unchanged.
//
// Driven through the REAL route and the REAL SMS helper and consent gate.
// Substituted: the database (a small engine that answers embedded client
// columns exactly as the select string asks for them), the email provider
// (a recording fake), Twilio (a fetch fake), cron auth, heartbeat and alerts.
// The mock honors whatever columns a query names, so it does not prescribe how
// the repair reads the flag.
// ===========================================================================

const h = vi.hoisted(() => {
  const START = "2026-10-09T17:00:00.000Z";
  type ClientRow = {
    name: string;
    email: string | null;
    phone: string | null;
    sms_consent_at: string | null;
    sms_opted_out_at: string | null;
    sms_opt_out_source: "twilio_stop" | "practitioner" | null;
    archived_at: string | null;
  };
  const freshClient = (): ClientRow => ({
    name: "Client",
    email: "client@example.test",
    phone: "604-555-0199",
    sms_consent_at: "2026-09-01T00:00:00Z",
    sms_opted_out_at: null,
    sms_opt_out_source: null,
    archived_at: null,
  });
  const state = {
    // HON-48: the practitioner name each client reminder was given.
    reminderPractitionerNames: [] as Array<string | null>,
    client: freshClient(),
    /** Runs once, at the first read AFTER discovery (the post-discovery pre-filter / refresh). */
    archiveAfterDiscovery: false,
    /** A STOP (row stamp + ledger STOP on the sender) lands after the reminder was selected, before it is sent. */
    stopAfterDiscovery: false,
    /** Runs when the email claim is taken, i.e. strictly after the claim. */
    archiveAfterClaim: false,
    discovered: false,
    /** Extra appointments (other clients) in the email 24h window, for the budget test. */
    crowd: [] as Array<{ id: string; starts_at: string; archived: boolean }>,
    queries: 0,
    emailSent: new Set<string>(),
    smsSentAt: new Set<string>(),
    emailSends: [] as string[],
    emailClaims: [] as string[],
    emailReleases: [] as Array<{ id: string; ok: boolean }>,
    emailResults: [] as Array<{ id: string; ok: boolean }>,
    rpcs: [] as string[],
    /** 0410 keyword facts for the client's phone, when a test sets them (null = the helper's sendable default). */
    keywords: null as null | Array<{ sender: string | null; last_stop_at: string | null; last_start_at: string | null }>,
    /** 0410 per-purpose consent times for the facts, when a test sets them. */
    consents: null as null | Array<{ purpose: string; last_at: string; last_verified_at: string | null; last_version?: string }>,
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
      send_intake_reminders: false,
      show_treatment_time_to_clients: false,
    },
    practitioner: null,
  };

  /** Embedded `client:clients(a, b, c)` columns, as the select string names them. */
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
    const answer = () => {
      if (table !== "appointments") return { data: [], error: null };
      const wants =
        hasIs("reminder_24h_sent_at") ? "email24" : hasIs("sms_reminder_24h_sent_at") ? "sms24" : null;
      if (!wants) return { data: [], error: null };
      state.queries += 1;
      // The query's own filter on the joined client, honored exactly as asked.
      const filtersArchived = filters.some(([op, c, v]) => op === "is" && c === "client.archived_at" && v === null);
      const rows: Array<{ id: string; starts_at: string; archived: boolean; real: boolean }> = [];
      if (wants === "email24") {
        for (const c of state.crowd) rows.push({ ...c, real: false });
      }
      const already = wants === "email24" ? state.emailSent.has(APPT.id) : state.smsSentAt.has(APPT.id);
      if (!already) rows.push({ id: APPT.id, starts_at: START, archived: !!state.client.archived_at, real: true });
      let out = rows.filter((r) => !(filtersArchived && r.archived));
      out.sort((x, y) => (x.starts_at === y.starts_at ? x.id.localeCompare(y.id) : x.starts_at.localeCompare(y.starts_at)));
      const m = /starts_at\.gt\.\"([^\"]+)\",and\(starts_at\.eq\.\"[^\"]+\",id\.gt\.\"([^\"]+)\"\)/.exec(orClause);
      if (m) out = out.filter((r) => r.starts_at > m[1]! || (r.starts_at === m[1] && r.id > m[2]!));
      out = out.slice(0, limitN);
      if (out.length) state.discovered = true;
      const cl = embeddedClient(select);
      return {
        data: out.map((r) => ({
          ...APPT,
          id: r.id,
          starts_at: r.starts_at,
          ...(cl ? { client: r.real ? cl : { ...cl, archived_at: r.archived ? "2026-01-01T00:00:00Z" : null } } : {}),
        })),
        error: null,
      };
    };
    const b: Record<string, unknown> = {};
    b.select = (s: string) => {
      select = s;
      return b;
    };
    for (const m of ["order", "abortSignal"]) b[m] = () => b;
    b.limit = (n: number) => {
      limitN = n;
      return b;
    };
    b.or = (c: string) => {
      orClause = c;
      return b;
    };
    for (const op of ["eq", "is", "lt", "gte", "lte"]) {
      b[op] = (column: string, value: unknown) => {
        filters.push([op, column, value]);
        return b;
      };
    }
    b.maybeSingle = () => {
      // A read made after discovery, by id: this is where an archive lands
      // "after discovery, before send".
      if (state.discovered && state.archiveAfterDiscovery) {
        state.client.archived_at = "2026-10-09T12:00:00Z";
        state.archiveAfterDiscovery = false;
      }
      if (state.discovered && state.stopAfterDiscovery) {
        state.client.sms_opted_out_at = "2026-10-08T16:59:00Z";
        state.client.sms_opt_out_source = "twilio_stop";
        state.keywords = [{ sender: "+15550001111", last_stop_at: "2026-10-08T16:59:00Z", last_start_at: null }];
        state.stopAfterDiscovery = false;
      }
      if (table === "clients" || table === "studios") {
        // A by-id live read: answer exactly the columns the select names.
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
      if (fn === "sms_send_permission_facts" && (state.keywords || state.consents)) {
        const base = permissionRpc(fn, args)!.data as Record<string, unknown>;
        return Promise.resolve({
          data: {
            ...base,
            keywords: state.keywords ?? [],
            // 0426: each consent row carries the current wording's version unless a test says otherwise
            ...(state.consents ? { consents: state.consents.map((c) => ({ last_version: "appointment_sms_consent_v3", ...c })) } : {}),
          },
          error: null,
        }) as never;
      }
      const permission = permissionRpc(fn, args);
      if (permission) return Promise.resolve(permission) as never;
      state.rpcs.push(fn);
      if (fn === "claim_reminder_sms_send") {
        return Promise.resolve({ data: [{ result: "claimed", starts_at: START }], error: null });
      }
      if (fn === "begin_appointment_sms_message") {
        return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
      }
      if (fn === "settle_sms_message") {
        state.smsSentAt.add(APPT.id);
        return Promise.resolve({ data: "settled", error: null });
      }
      void args;
      return Promise.resolve({ data: null, error: null });
    },
  };
  return { state, admin, APPT };
});

vi.mock("@/lib/cron/reminder-scan-coordinator", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/cron/reminder-scan-coordinator")>();
  return { ...actual, createUpstashReminderScanCoordinator: () => ({
    acquire: async () => "offline-fixture", rotation: async () => ({ version: 1 as const, next: "email24h" as const, known: [] }),
    checkpoint: async () => null, renew: async () => true, save: async () => true, release: async () => undefined,
  }) };
});
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => h.admin }));
// 0247 compatibility: this suite drives the PRE-0247 (legacy claim) email path; the mode choice
// is proved in reminder-authority-dispatch.test.ts.
vi.mock("@/lib/email/reminder-authority-mode", () => ({ detectReminderAuthorityMode: async () => "legacy" }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: () => Promise.resolve() }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.care" }));
vi.mock("@/lib/email/send-appointment", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/email/send-appointment")>();
  return {
    ...actual,
    // The claim is the only gate the real function adds; model it as a set.
    claimEmailSendOutcome: async (_a: unknown, id: string) => {
      if (h.state.emailClaims.includes(id)) return "lost";
      h.state.emailClaims.push(id);
      if (h.state.archiveAfterClaim) h.state.client.archived_at = "2026-10-09T12:00:00Z";
      return "claimed";
    },
    recordEmailResult: async (_a: unknown, id: string, _t: string, ok: boolean) => {
      h.state.emailResults.push({ id, ok });
      // The real function clears the claim; success also stamps sent_at.
      h.state.emailClaims = h.state.emailClaims.filter((c) => c !== id);
      if (ok) h.state.emailSent.add(id);
      else h.state.emailReleases.push({ id, ok });
    },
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
import { CLIENT_FALLBACK, LEAKY_PRACTITIONERS, PRACTITIONER_EMAIL } from "../../../lib/email/practitioner-name-leak-helpers";

const ENV_KEYS = ["APPOINTMENT_SIGNING_SECRET", "VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "NEXT_PUBLIC_APP_URL"] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-08T17:00:00.000Z"));
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  delete process.env.VERCEL_ENV;
  process.env.APPOINTMENT_SIGNING_SECRET = "s".repeat(48);
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  const s = h.state;
  s.client = s.freshClient();
  s.keywords = null;
  s.consents = null;
  s.archiveAfterDiscovery = false;
  s.stopAfterDiscovery = false;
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

describe("control: an unarchived client is reminded by email and SMS", () => {
  it("one email and one SMS go out", async () => {
    const body = await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body.reminder_24h).toMatchObject({ succeeded: 1 });
    expect(body.sms_reminder_24h).toMatchObject({ succeeded: 1 });
  });
});

describe("an archived client is not messaged (archived before discovery)", () => {
  it("no email, no SMS, never recorded as sent, no claim left behind", async () => {
    h.state.client.archived_at = "2026-10-01T00:00:00Z";
    await run();
    expect(h.state.emailSends).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSent.size).toBe(0);
    expect(h.state.smsSentAt.size).toBe(0);
    expect(h.state.emailClaims).toEqual([]);
    expect(h.state.rpcs).not.toContain("settle_sms_message");
  });
});

describe("a client archived AFTER discovery and before send is not messaged", () => {
  it("SMS: archived between discovery and the pre-dispatch refresh", async () => {
    h.state.archiveAfterDiscovery = true;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.smsSentAt.size).toBe(0);
  });

  it("email: archived after the claim is taken; the claim is released as a failure, never a send", async () => {
    h.state.archiveAfterClaim = true;
    await run();
    expect(h.state.emailSends).toEqual([]);
    expect(h.state.emailSent.size).toBe(0);
    // Released through the existing accounting: recorded as NOT sent.
    expect(h.state.emailResults).toEqual([{ id: h.APPT.id, ok: false }]);
    expect(h.state.emailClaims).toEqual([]);
  });
});

describe("retry safety", () => {
  it("running the cron again after an archived refusal sends nothing", async () => {
    h.state.client.archived_at = "2026-10-01T00:00:00Z";
    await run();
    await run();
    expect(h.state.emailSends).toEqual([]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("an unarchived client is sent exactly once across two runs", async () => {
    await run();
    await run();
    expect(h.state.emailSends).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a client unarchived after a refusal is sent on the next run (the refusal burned nothing permanent)", async () => {
    h.state.client.archived_at = "2026-10-01T00:00:00Z";
    await run();
    expect(h.state.emailSends).toEqual([]);
    h.state.client.archived_at = null;
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("consent, STOP and suppression are unchanged (archived or not)", () => {
  it("SMS consent never given: no SMS", async () => {
    h.state.client.sms_consent_at = null;
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("STOPped client: no SMS", async () => {
    h.state.client.sms_opted_out_at = "2026-09-20T00:00:00Z";
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("STOPped client: the email reminder is unaffected (STOP is an SMS channel control)", async () => {
    h.state.client.sms_opted_out_at = "2026-09-20T00:00:00Z";
    await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  // 0410 (Sam, 4 Dec 2026): a Twilio STOP is decided by the keyword ledger at send time, keyed (sender, phone).
  const SENDER = "+15550001111"; // TWILIO_FROM_NUMBER above
  const twilioStop = (lastStartAt: string | null = null, sender: string | null = SENDER) => {
    h.state.client.sms_opted_out_at = "2026-09-20T00:00:00Z";
    h.state.client.sms_opt_out_source = "twilio_stop";
    h.state.keywords = [{ sender, last_stop_at: "2026-09-20T00:00:00Z", last_start_at: lastStartAt }];
  };

  it("a reminder queued before the STOP: no SMS at send time, and the email reminder still goes, once", async () => {
    twilioStop();
    const body = await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.rpcs).not.toContain("claim_reminder_sms_send");
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(body.reminder_24h).toMatchObject({ succeeded: 1 });
  });

  it("a STOP only in the ledger (no row stamp yet) also blocks the SMS", async () => {
    h.state.keywords = [{ sender: SENDER, last_stop_at: "2026-09-20T00:00:00Z", last_start_at: null }];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("required test (c): a reminder SELECTED before the STOP is suppressed at send time; the email still goes once", async () => {
    h.state.stopAfterDiscovery = true;
    const body = await run();
    expect(h.state.stopAfterDiscovery).toBe(false); // the STOP really landed after discovery
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.rpcs).not.toContain("claim_reminder_sms_send");
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(body.reminder_24h).toMatchObject({ succeeded: 1 });
  });

  it("required test (a), the deploy window: a row stamp with NO ledger event (a STOP the old route handled) blocks the SMS; email still goes", async () => {
    h.state.client.sms_opted_out_at = "2026-09-20T00:00:00Z";
    h.state.client.sms_opt_out_source = "twilio_stop";
    h.state.keywords = [];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("a START from the same number EARLIER than the row stamp does not lift it", async () => {
    twilioStop("2026-09-19T00:00:00Z");
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("START to the same number lifts it: the reminder SMS goes (the row stamp is not the authority)", async () => {
    twilioStop("2026-09-21T00:00:00Z");
    await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("START to a different number lifts nothing", async () => {
    twilioStop();
    h.state.keywords!.push({ sender: "+15550002222", last_stop_at: null, last_start_at: "2026-09-21T00:00:00Z" });
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // Sam (4 Dec 2026): a legacy shared-number STOP is lifted only by a VERIFIED fresh consent to that studio, for that purpose.
  const legacyStop = () => {
    h.state.client.sms_opted_out_at = "2026-09-20T00:00:00Z";
    h.state.client.sms_opt_out_source = "twilio_stop";
    h.state.keywords = [{ sender: null, last_stop_at: "2026-09-20T00:00:00Z", last_start_at: null }];
  };

  it("legacy STOP + a LATER but UNVERIFIED booking-form consent: SMS stays suppressed, the email reminder is sent", async () => {
    legacyStop();
    h.state.consents = [{ purpose: "appointment_reminders", last_at: "2026-10-01T00:00:00Z", last_verified_at: null }];
    const body = await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(body.reminder_24h).toMatchObject({ succeeded: 1 });
  });

  it("legacy STOP + a later VERIFIED consent for reminders lifts nothing (Sam, 7 Dec 2026: an unknown-sender STOP stays until its scope is resolved)", async () => {
    legacyStop();
    h.state.consents = [{ purpose: "appointment_reminders", last_at: "2026-10-01T00:00:00Z", last_verified_at: "2026-10-01T00:00:00Z" }];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("legacy STOP + a VERIFIED consent for ANOTHER purpose (confirmations) lifts nothing for reminders", async () => {
    legacyStop();
    h.state.consents = [{ purpose: "appointment_confirmations", last_at: "2026-10-01T00:00:00Z", last_verified_at: "2026-10-01T00:00:00Z" }];
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });

  it("a practitioner's withdrawal is never lifted by the ledger", async () => {
    h.state.client.sms_opted_out_at = "2026-09-20T00:00:00Z";
    h.state.client.sms_opt_out_source = "practitioner";
    await run();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
  });
});

describe("archived clients do not crowd out eligible ones in the scan budget (MSG-001 class)", () => {
  it("a page of archived appointments ahead of the window does not consume the candidate budget", async () => {
    // 260 archived visits all start before the eligible one: more than the
    // 200-candidate / 8-query ceiling of one fire. Unfiltered, the scan spends
    // the whole budget on them and never reaches the eligible reminder.
    h.state.crowd = Array.from({ length: 260 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`,
      starts_at: `2026-10-09T${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`,
      archived: true,
    }));
    const body = await run();
    expect(h.state.emailSends).toEqual(["client@example.test"]);
    expect(body.reminder_24h).toMatchObject({ succeeded: 1 });
  });

  it("control: the same crowd of NON-archived appointments is still bounded by the budget", async () => {
    h.state.crowd = Array.from({ length: 260 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`,
      starts_at: `2026-10-09T${String(10 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00.000Z`,
      archived: false,
    }));
    // What the archived filter protects: an unfiltered crowd spends the whole
    // fire's budget (8 queries) and the eligible reminder is not reached; the
    // run reports an incomplete scan (500) and resumes on a later fire.
    const res = await GET(new Request("https://hone.care/api/cron/appointment-reminders"));
    expect(res.status).toBe(500);
    expect(h.state.queries).toBeLessThanOrEqual(8);
    expect(h.state.emailSends).toEqual([]);
  });
});

// HON-48. A blank (or email-shaped) display name never sends the practitioner's
// email address in a client reminder; the reminder says "your practitioner".
describe("HON-48 reminders: a client reminder never names the practitioner by email", () => {
  it.each(LEAKY_PRACTITIONERS)("display name %s", async (_label, displayName) => {
    (h.APPT as { practitioner: unknown }).practitioner = { display_name: displayName, email: PRACTITIONER_EMAIL };
    await run();
    expect(h.state.reminderPractitionerNames).toEqual([CLIENT_FALLBACK]);
  });

  it("a set display name is still used", async () => {
    (h.APPT as { practitioner: unknown }).practitioner = { display_name: "Ana", email: PRACTITIONER_EMAIL };
    await run();
    expect(h.state.reminderPractitionerNames).toEqual(["Ana"]);
  });

});
