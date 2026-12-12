import { describe, expect, it } from "vitest";
import { runReminderScanBatch, type ReminderScanCursor, type ReminderScanPass } from "@/lib/cron/reminder-scan-coordinator";
import { reminderWindowIso } from "@/lib/cron/reminder-schedule";
import { smsReminderScanWindowIso } from "@/lib/sms/reminder-quiet-hours";
import { applySmsClientPrefilter, clientMayReceiveSmsReminder, SMS_CLIENT_REQUIREMENTS, type SmsClientFields } from "@/lib/cron/sms-reminder-eligibility";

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
  type Value = string | null;
  const values: Value[] = [null, "", "2026-09-01T00:00:00Z", "604-555-0199"];
  function excludedByPrefilter(client: SmsClientFields): boolean {
    const checks: Array<(c: SmsClientFields) => boolean> = [];
    const q = {
      is: (column: string, value: null) => { const f = column.slice("client.".length) as keyof SmsClientFields; checks.push((c) => c[f] === value); return q; },
      not: (column: string, op: string, value: null) => { if (op !== "is") throw new Error(op); const f = column.slice("client.".length) as keyof SmsClientFields; checks.push((c) => c[f] !== value); return q; },
    };
    applySmsClientPrefilter(q);
    expect(checks).toHaveLength(SMS_CLIENT_REQUIREMENTS.length);
    return !checks.every((check) => check(client));
  }
  it("for every combination of null, empty and set values on the client fields the send path reads", () => {
    const bad: string[] = [];
    for (const phone of values) for (const consent of values) for (const opted of values) for (const archived of values) {
      const client: SmsClientFields = { phone, sms_consent_at: consent, sms_opted_out_at: opted, archived_at: archived };
      if (excludedByPrefilter(client) && clientMayReceiveSmsReminder(client)) bad.push(JSON.stringify(client));
    }
    expect(bad).toEqual([]);
  });
  it("and it does exclude the rows that can never send (no phone, no consent, opted out), so they cannot sit at the head of a fresh scan", () => {
    const ok: SmsClientFields = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, archived_at: null };
    expect(excludedByPrefilter(ok)).toBe(false);
    for (const change of [{ phone: null }, { sms_consent_at: null }, { sms_opted_out_at: "2026-10-01T00:00:00Z" }]) {
      expect(excludedByPrefilter({ ...ok, ...change })).toBe(true);
    }
  });
});
