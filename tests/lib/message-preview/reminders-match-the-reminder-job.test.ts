import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const shared = vi.hoisted(() => ({ h: null as null | typeof import("./harness") }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => shared.h!.admin }));
vi.mock("@/lib/email/client", () => ({ FROM_ADDRESS: "Hone <hello@example.test>", resend: null, getResendTransport: () => shared.h!.emailTransport }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
vi.mock("@/lib/cron/auth", () => ({ isAuthorizedCronRequest: () => true }));
vi.mock("@/lib/cron/reminder-heartbeat", () => ({ recordReminderRunSuccess: async () => undefined }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async () => undefined }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.example.test" }));
vi.mock("@/lib/platform-leads/alert-delivery", () => ({ REMINDER_TRIGGER_LEAD_ALERT_REPORT_MS: 0, recoverLeadAlertsOnReminderTrigger: async () => ({ ran: false, reason: "off" }) }));
vi.mock("@/lib/cron/reminder-scan-coordinator", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/cron/reminder-scan-coordinator")>()),
  createUpstashReminderScanCoordinator: () => ({
    acquire: async () => "synthetic", rotation: async () => ({ version: 1 as const, next: "email24h" as const, known: [] }),
    checkpoint: async () => null, renew: async () => true, release: async () => undefined, save: async () => true,
  }),
}));

import * as harness from "./harness";
import { GET } from "@/app/api/cron/appointment-reminders/route";
import { MAX_ATTEMPTS } from "@/lib/cron/reminder-candidate-query";
import { buildJourney, type Channel, type JourneyStep } from "@/lib/message-preview/journey";

const { appointmentRow, has, IDS, inputFor, seed, world } = harness;
shared.h = harness;

const TICK = 15 * 60_000;
const HOUR = 60 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("TWILIO_ACCOUNT_SID", `AC${"1".repeat(32)}`);
  vi.stubEnv("TWILIO_AUTH_TOKEN", "synthetic");
  vi.stubEnv("TWILIO_FROM_NUMBER", "+15550001111");
  for (const k of ["APPOINTMENT_SIGNING_SECRET", "INTAKE_SIGNING_SECRET", "CRON_SECRET"]) vi.stubEnv(k, "synthetic-secret-for-tests-only-0123456789");
  vi.stubGlobal("fetch", harness.textProvider);
  for (const m of ["log", "info", "warn", "error"] as const) vi.spyOn(console, m).mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function runJob(fromMs: number, untilMs: number) {
  for (let t = Math.ceil(fromMs / TICK) * TICK; t <= untilMs; t += TICK) {
    vi.setSystemTime(new Date(t));
    const res = await GET(new Request("https://hone.example.test/api/cron/appointment-reminders"));
    expect(res.status).toBe(200);
  }
}

type Seen = { email: number | null; text: number | null; emailIntakeOnly: boolean; intake: boolean; preCare: boolean };

function seen(kind: "24h" | "2h", startsAtMs: number): Seen {
  const mine = world.sent.filter((s) => (kind === "24h" ? startsAtMs - s.atMs > 6 * HOUR : startsAtMs - s.atMs <= 6 * HOUR));
  const emails = mine.filter((s) => s.channel === "email");
  const texts = mine.filter((s) => s.channel === "text");
  expect(emails.length).toBeLessThanOrEqual(1);
  expect(texts.length).toBeLessThanOrEqual(1);
  return {
    email: emails[0]?.atMs ?? null,
    text: texts[0]?.atMs ?? null,
    emailIntakeOnly: emails.some((s) => !/\/cancel\/|\/reschedule\//.test(s.body)),
    intake: mine.some(has.intakeLink),
    preCare: emails.some(has.preCare),
  };
}

const at = (c: Channel) => (c.kind === "goes" ? c.window!.firstMs : null);
const promised = (s: JourneyStep): Seen => ({
  email: at(s.email),
  text: at(s.text),
  emailIntakeOnly: s.emailIsIntakeOnly,
  intake: s.carriesIntake && (s.email.kind === "goes" || s.text.kind === "goes"),
  preCare: s.carriesPreCare && s.email.kind === "goes",
});

const off = { send_24h_reminders: false, send_2h_reminders: false };
const noTexts = { send_24h_sms_reminders: false, send_2h_sms_reminders: false };
const emailAsBackup = { reminder_24h_email_fallback: true, reminder_2h_email_fallback: true };
const start = (iso: string) => ({ startsAtMs: Date.parse(iso) });

const CASES: Array<[string, harness.Case]> = [
  ["every reminder on, form not finished", {}],
  ["every reminder on, form finished", { intake: "finished" }],
  ["form started before", { intake: "unfinished" }],
  ["reminder emails off, form not finished", { studio: off }],
  ["reminder emails off, form finished", { studio: off, intake: "finished" }],
  ["reminder emails off, form reminders off", { studio: { ...off, send_intake_reminders: false } }],
  ["form reminders off", { studio: { send_intake_reminders: false } }],
  ["reminder texts off", { studio: noTexts }],
  ["everything off", { studio: { ...off, ...noTexts, send_intake_reminders: false } }],
  ["only the first reminder", { studio: { send_2h_reminders: false, send_2h_sms_reminders: false, send_intake_reminders: false } }],
  ["client did not agree to texts", { agreedToTexts: false }],
  ["no pre-care text", { service: { name: "Electrolysis", modality: "electrolysis", hasPreCare: false } }],
  ["8:30 AM visit moves the second text later", start("2027-01-13T13:30:00.000Z")],
  ["8:05 AM visit, off the quarter hour", start("2027-01-13T13:05:00.000Z")],
  ["8:00 AM visit has no time for the second text", start("2027-01-13T13:00:00.000Z")],
  ["7:00 AM visit", start("2027-01-13T12:00:00.000Z")],
  ["9:30 PM visit moves the first text earlier", start("2027-01-14T02:30:00.000Z")],
  ["11:50 PM visit", start("2027-01-14T04:50:00.000Z")],
  ["visit just after the clocks go forward", { ...start("2027-03-14T14:20:00.000Z"), nowMs: Date.parse("2027-03-08T15:00:00.000Z") }],
  ["visit just after the clocks go back", { ...start("2027-11-07T15:10:00.000Z"), nowMs: Date.parse("2027-11-01T15:00:00.000Z") }],
  ["half-hour time zone", { ...start("2027-01-13T17:00:00.000Z"), studio: { timezone: "Asia/Kolkata" } }],
  ["booked the evening before", { ...start("2027-01-13T16:00:00.000Z"), nowMs: Date.parse("2027-01-12T23:05:00.000Z") }],
  ["booked while the first reminder is already due", { ...start("2027-01-13T17:00:00.000Z"), nowMs: Date.parse("2027-01-12T17:10:00.000Z") }],
  ["booked on the minute the job runs", { ...start("2027-01-13T17:00:00.000Z"), nowMs: Date.parse("2027-01-12T17:15:00.000Z") }],
  ["booked while the second reminder is already due", { ...start("2027-01-13T17:00:00.000Z"), nowMs: Date.parse("2027-01-13T15:05:00.000Z") }],
  ["booked while a moved text is already due", { ...start("2027-01-13T13:30:00.000Z"), nowMs: Date.parse("2027-01-13T13:05:00.000Z") }],
  ["email as backup, client agreed to texts", { studio: emailAsBackup }],
  ["email as backup, client did not agree to texts", { studio: emailAsBackup, agreedToTexts: false }],
  ["email as backup, texts held", { studio: emailAsBackup, textsHeld: true }],
  ["email as backup, texts held, second text moved", { ...start("2027-01-13T13:30:00.000Z"), studio: emailAsBackup, textsHeld: true }],
  ["email as backup, texts held, first text moved earlier", { ...start("2027-01-14T02:30:00.000Z"), studio: emailAsBackup, textsHeld: true }],
  ["email as backup, no time for the second text", { ...start("2027-01-13T13:00:00.000Z"), studio: emailAsBackup }],
  ["email as backup, booked after the last text", { ...start("2027-01-14T02:30:00.000Z"), studio: emailAsBackup, nowMs: Date.parse("2027-01-13T02:05:00.000Z") }],
  ["email as backup, booked one hour before", { ...start("2027-01-13T16:00:00.000Z"), studio: emailAsBackup, nowMs: Date.parse("2027-01-13T15:05:00.000Z") }],
  ["booked one hour before", { ...start("2027-01-13T16:00:00.000Z"), nowMs: Date.parse("2027-01-13T15:05:00.000Z") }],
];

describe("the preview matches the reminder job", () => {
  it.each(CASES)("%s", async (_name, c) => {
    const input = inputFor(c);
    const journey = buildJourney(input);
    if (!journey.open) throw new Error("expected an open path");
    if (input.textsHeld) vi.stubEnv("VERCEL_ENV", "preview");
    seed(input);
    world.tables.appointments = [appointmentRow(new Date(input.startsAtMs).toISOString())];
    if (input.intake === "none") world.tables.client_intake_forms = [{ id: "form-1", studio_id: IDS.studio, client_id: IDS.client, status: "in_progress", deleted_at: null, created_at: "2026-09-01T00:00:00.000Z" }];
    await runJob(Math.max(input.nowMs, input.startsAtMs - 36 * HOUR), input.startsAtMs + HOUR);
    const [first, second] = [journey.before.find((s) => s.id === "reminder_24h")!, journey.before.find((s) => s.id === "reminder_2h")!];
    expect({ first: seen("24h", input.startsAtMs), second: seen("2h", input.startsAtMs) }).toEqual({ first: promised(first), second: promised(second) });
  });

  it("the latest time shown is the last run that can still send", async () => {
    const input = inputFor();
    const journey = buildJourney(input);
    if (!journey.open) throw new Error("expected an open path");
    for (const s of journey.before.filter((x) => x.id.startsWith("reminder"))) {
      for (const channel of ["email", "text"] as const) {
        const c = s[channel];
        if (c.kind !== "goes" || !c.window) throw new Error("expected a send");
        for (const [from, want] of [[c.window.lastMs, 1], [c.window.lastMs + TICK, 0]] as const) {
          seed(input);
          world.tables.appointments = [appointmentRow(new Date(input.startsAtMs).toISOString())];
          const until = s.id === "reminder_24h" ? input.startsAtMs - 6 * HOUR : input.startsAtMs;
          await runJob(from, until);
          expect(world.sent.filter((x) => x.channel === channel), `${s.id} ${channel}`).toHaveLength(want);
        }
      }
    }
  });

  it("a text that is refused is tried as often as the preview says, and the email still goes", async () => {
    const input = inputFor({ studio: { send_2h_reminders: false, send_2h_sms_reminders: false, send_intake_reminders: false } });
    const journey = buildJourney(input);
    if (!journey.open) throw new Error("expected an open path");
    seed(input);
    world.tables.appointments = [appointmentRow(new Date(input.startsAtMs).toISOString())];
    world.textAnswer = "refused";
    await runJob(input.startsAtMs - 30 * HOUR, input.startsAtMs);
    expect(world.attempts).toEqual({ email: 1, text: journey.before.find((s) => s.id === "reminder_24h")!.textTries });
    expect(MAX_ATTEMPTS).toBe(3);
  });

  it("a text with an unclear answer is not tried again", async () => {
    const input = inputFor({ studio: { send_2h_reminders: false, send_2h_sms_reminders: false, send_intake_reminders: false } });
    seed(input);
    world.tables.appointments = [appointmentRow(new Date(input.startsAtMs).toISOString())];
    world.textAnswer = "unclear";
    await runJob(input.startsAtMs - 30 * HOUR, input.startsAtMs);
    expect(world.attempts).toEqual({ email: 1, text: 1 });
  });

  it("a client's own choice stops one reminder, as the preview says it can", async () => {
    const input = inputFor();
    const journey = buildJourney(input);
    if (!journey.open) throw new Error("expected an open path");
    expect(journey.before.filter((s) => s.clientCanTurnOff).map((s) => s.id)).toEqual(["reminder_24h", "reminder_2h"]);
    seed(input);
    world.tables.appointments = [appointmentRow(new Date(input.startsAtMs).toISOString())];
    world.tables.client_reminder_preferences = [
      { studio_id: IDS.studio, client_id: IDS.client, reminder: "email_24h", enabled: false },
      { studio_id: IDS.studio, client_id: IDS.client, reminder: "sms_2h", enabled: false },
    ];
    await runJob(input.startsAtMs - 36 * HOUR, input.startsAtMs);
    expect(world.sent.map((s) => s.channel)).toEqual(["text", "email"]);
  });

  it("on a test copy of Hone no text goes and the emails do", async () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    const input = inputFor({ textsHeld: true });
    const journey = buildJourney(input);
    if (!journey.open) throw new Error("expected an open path");
    expect(journey.before.every((s) => s.text.kind === "not_sent" && s.text.reason === "texts_held")).toBe(true);
    seed(input);
    world.tables.appointments = [appointmentRow(new Date(input.startsAtMs).toISOString())];
    await runJob(input.startsAtMs - 36 * HOUR, input.startsAtMs);
    expect(world.sent.map((s) => s.channel)).toEqual(["email", "email"]);
  });
});
