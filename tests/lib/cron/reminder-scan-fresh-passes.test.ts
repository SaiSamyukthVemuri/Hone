import { isSupportedSmsDestination, normalizePhoneForSms } from "@/lib/sms/phone";
import { describe, expect, it } from "vitest";
import { runReminderScanBatch, type ReminderScanCursor, type ReminderScanPass } from "@/lib/cron/reminder-scan-coordinator";
import { reminderWindowIso } from "@/lib/cron/reminder-schedule";
import { smsReminderScanWindowIso } from "@/lib/sms/reminder-quiet-hours";
import { passesConsentGate } from "@/lib/sms/consent-gate";
import { PostgrestClient } from "@supabase/postgrest-js";
import { buildReminderCandidateQuery } from "@/lib/cron/reminder-candidate-query";
import { matchesPostgrestOr } from "../../fixtures/postgrest-or-filter";
import { applySmsClientPrefilter, clientMayReceiveSmsReminder, phonePassesSmsReadPattern, SMS_CLIENT_REQUIREMENTS, type SmsClientFields } from "@/lib/cron/sms-reminder-eligibility";

const MIN = 60_000;

function fakeCoordinator() {
  const checkpoints = new Map<string, unknown>();
  let rotation: { version: 1; next: ReminderScanPass; known: ReminderScanPass[] } = { version: 1, next: "email24h", known: [] };
  return {
    acquire: async () => "token",
    rotation: async () => ({ ...rotation, known: [...rotation.known] }),
    checkpoint: async (_t: string, pass: ReminderScanPass) => (checkpoints.has(pass) ? structuredClone(checkpoints.get(pass)) : null),
    renew: async () => true,
    save: async (_t: string, pass: ReminderScanPass, state: unknown, rot: typeof rotation) => {
      checkpoints.set(pass, structuredClone(state));
      rotation = { ...rot, known: [...rot.known] };
      return true;
    },
    release: async () => undefined,
  } as unknown as Parameters<typeof runReminderScanBatch>[0]["coordinator"];
}

describe("email passes keep their checkpoints; SMS passes start fresh every run", () => {
  it("a second run resumes the unfinished email pass after its saved cursor, while the SMS pass reads from the start of its window again", async () => {
    const t0 = Date.parse("2026-12-14T12:00:00.000Z");
    const rowsFor = (pass: ReminderScanPass, now: number) => {
      const w = pass.startsWith("sms") ? smsReminderScanWindowIso(pass.endsWith("24h") ? "24h" : "2h", now) : reminderWindowIso(pass.endsWith("24h") ? "24h" : "2h", now);
      const from = Date.parse(w.startIso) + MIN;
      return Array.from({ length: 300 }, (_, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, starts_at: new Date(from + Math.floor(i / 10) * MIN).toISOString() }));
    };
    const firstAfter = new Map<string, Array<ReminderScanCursor | null>>();
    const coordinator = fakeCoordinator();
    for (const now of [t0, t0 + 15 * MIN]) {
      const seen = new Set<ReminderScanPass>();
      await runReminderScanBatch({
        coordinator,
        now: () => now,
        fresh: new Set<ReminderScanPass>(["sms24h", "sms2h"]),
        readPage: async (pass, q) => {
          if (!seen.has(pass)) { seen.add(pass); firstAfter.set(pass, [...(firstAfter.get(pass) ?? []), q.after]); }
          if (pass !== "email24h" && pass !== "sms2h") return [];
          const after = q.after;
          return rowsFor(pass, t0)
            .filter((r) => Date.parse(r.starts_at) >= Date.parse(q.startIso) && Date.parse(r.starts_at) <= Date.parse(q.endIso))
            .filter((r) => !after || r.starts_at > after.startsAt || (r.starts_at === after.startsAt && r.id > after.id))
            .slice(0, q.limit);
        },
        handle: async () => ({ kind: "skipped", attempted: false }),
      });
    }
    expect(firstAfter.get("email24h")?.[0]).toBeNull();
    expect(firstAfter.get("email24h")?.[1], "the email pass resumes from its saved cursor").not.toBeNull();
    expect(firstAfter.get("sms2h"), "the SMS pass never resumes from a saved cursor").toEqual([null, null]);
  });
});

describe("the SMS read pre-filter never excludes a row the send path would send", () => {
  type Client = SmsClientFields;
  const studio = { id: "synthetic-studio", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true };
  // The real send rule: the route's archived check plus the consent gate the send path runs, fed every column (sms_opt_out_source included).
  const sendable = (c: Client) => {
    const gate = passesConsentGate({ studio, client: c, smsType: "reminder_2h" });
    return c.archived_at == null && gate.ok && isSupportedSmsDestination(gate.normalizedPhone);
  };
  function excludedByPrefilter(client: Client): boolean {
    const checks: Array<(c: Client) => boolean> = [];
    const field = (column: string) => column.slice("client.".length) as keyof Client;
    const q = {
      is: (column: string, value: null) => { const f = field(column); checks.push((c) => c[f] === value); return q; },
      not: (column: string, op: string, value: null) => { if (op !== "is") throw new Error(op); const f = field(column); checks.push((c) => c[f] !== value); return q; },
      filter: (column: string, op: string, value: string) => { if (op !== "match") throw new Error(op); expect(column).toBe("client.sms_phone"); checks.push((c) => new RegExp(value).test(normalizePhoneForSms(c.phone) ?? "")); return q; },
      or: (filters: string, options: { referencedTable: string }) => { expect(options).toEqual({ referencedTable: "client" }); checks.push((c) => matchesPostgrestOr(filters, c)); return q; },
    };
    applySmsClientPrefilter(q);
    expect(checks).toHaveLength(SMS_CLIENT_REQUIREMENTS.length + 2);
    return !checks.every((check) => check(client));
  }
  const phones = [null, "", "12", "abc", "1234567", "12345678", "123456789", "604-555-0199", "+1 (604) 555-0199", "16045550199", " +44 20 7946 0958 ", "+1234567890123456", "1 604 555 0199 ext", "+12345678", "+123456789", "+1 234 5678", "12345678901"];
  // Timestamp columns hold null or a time; only the text column phone can be empty.
  const stamps = [null, "2026-09-01T00:00:00Z"];
  const sources = [null, "twilio_stop", "practitioner", "client_portal", "staff", "unknown"];
  const clients: Client[] = [];
  for (const phone of phones) for (const consent of stamps) for (const opted of stamps) for (const archived of [null, "2026-10-01T00:00:00Z"]) for (const source of sources) {
    clients.push({ phone, sms_consent_at: consent, sms_opted_out_at: opted, archived_at: archived, sms_opt_out_source: source });
  }
  it("HON-252 matches the actual destination gate for every NANP area and both exchange boundaries", () => {
    const mismatches: string[] = [];
    for (let area = 200; area < 1000; area++) {
      for (const exchange of ["155", "555"]) {
        const to = "+1" + area + exchange + "0100";
        if (phonePassesSmsReadPattern(to) !== isSupportedSmsDestination(to)) mismatches.push(to);
      }
    }
    expect(mismatches).toEqual([]);
  });
  it("for every generated client (phones, consent, opt-out and its source, archive), neither the read nor the route's early check drops a client the send gate would text", () => {
    expect(clients.some(sendable)).toBe(true);
    const bad = clients.filter((c) => sendable(c) && (excludedByPrefilter(c) || !clientMayReceiveSmsReminder(c)));
    expect(bad.map((c) => JSON.stringify(c))).toEqual([]);
  });
  it("and it does exclude the rows that can never send (no phone, no consent, opted out, fewer than 8 digits), so they cannot sit at the head of a fresh scan", () => {
    const ok: Client = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, archived_at: null, sms_opt_out_source: null };
    expect(excludedByPrefilter(ok)).toBe(false);
    for (const change of [{ phone: null }, { phone: "12" }, { phone: "1234567" }, { sms_consent_at: null }, { sms_opted_out_at: "2026-10-01T00:00:00Z" }]) {
      expect(excludedByPrefilter({ ...ok, ...change })).toBe(true);
    }
  });
  it("#1941 merged after #2222: a client opted out by a Twilio STOP passes the read and the route's early check, so the per-number ledger decides", () => {
    const stoppedThenStarted: Client = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: "2026-10-01T00:00:00Z", archived_at: null, sms_opt_out_source: "twilio_stop" };
    expect(sendable(stoppedThenStarted)).toBe(true);
    expect(excludedByPrefilter(stoppedThenStarted)).toBe(false);
    expect(clientMayReceiveSmsReminder(stoppedThenStarted)).toBe(true);
  });
  it.each([null, "practitioner", "client_portal", "staff", "unknown", "TWILIO_STOP", " twilio_stop"])(
    "any other opt-out source (%s) is still blocked by the read AND by the route's early check",
    (source) => {
      const optedOut: Client = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: "2026-10-01T00:00:00Z", archived_at: null, sms_opt_out_source: source };
      expect(excludedByPrefilter(optedOut)).toBe(true);
      expect(clientMayReceiveSmsReminder(optedOut)).toBe(false);
    },
  );
  it("the opt-out or-filter is scoped to the client embed, a separate key from the studio-scope or, so it can only narrow the read", () => {
    const db = new PostgrestClient("http://synthetic.local/rest/v1");
    const query = buildReminderCandidateQuery(db as never, {
      notSentColumn: "sms_reminder_2h_sent_at",
      attemptsColumn: "sms_reminder_2h_send_attempts",
      startIso: "2026-12-14T00:00:00.000Z",
      endIso: "2026-12-15T00:00:00.000Z",
      after: null,
      limit: 50,
      signal: new AbortController().signal,
      dueScopes: [{ studioIds: ["11111111-1111-4111-8111-111111111111"], ranges: [{ fromMs: Date.parse("2026-12-14T00:00:00.000Z"), untilMs: Date.parse("2026-12-15T00:00:00.000Z") }] }],
    }) as unknown as { url: URL };
    const params = query.url.searchParams;
    expect(params.getAll("client.or")).toEqual(["(sms_opted_out_at.is.null,sms_opt_out_source.eq.twilio_stop)"]);
    const scope = params.getAll("or");
    expect(scope).toHaveLength(1);
    expect(scope[0]).toContain("studio_id");
    expect(scope[0]).not.toContain("sms_opt");
    const otherStudio = { studio_id: "22222222-2222-4222-8222-222222222222", starts_at: "2026-12-14T12:00:00.000Z", id: "00000000-0000-4000-8000-000000000001" };
    expect(matchesPostgrestOr(scope[0]!.slice(1, -1), otherStudio)).toBe(false);
    expect(matchesPostgrestOr(scope[0]!.slice(1, -1), { ...otherStudio, studio_id: "11111111-1111-4111-8111-111111111111" })).toBe(true);
  });
});
