import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
import { sendBookingConfirmationSmsToClient, send24hReminderSmsToClient } from "@/lib/sms/send-appointment";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { generateIntakeToken } from "@/lib/intake/tokens";
import { SMS_SHORT_ID_LENGTH, isSmsShortId } from "@/lib/sms/short-links";
import { send2hReminderSmsToClient } from "@/lib/sms/send-appointment";
import { SMS_PREVIEW_SHORT_ID, previewStartsAt, smsPreviewLinks, studioSmsPreviews } from "@/lib/sms/preview";
import { readFileSync } from "node:fs";

const SID = `SM${"3c".repeat(16)}`;
const SHORT = /https:\/\/hone\.care\/i\/([A-Za-z0-9_-]{22})/g;
const h = { issue: { data: true as unknown, error: null as unknown }, rpcs: [] as Array<{ fn: string; args: Record<string, unknown> }> };
let startsAt: Date;
let intakeExpires: Date;
let manageUrl: string;
let intakeUrl: string;

function admin(): SupabaseClient {
  return {
    rpc(fn: string, args: Record<string, unknown>) {
      h.rpcs.push({ fn, args });
      if (fn === "issue_sms_short_link") return { abortSignal: () => Promise.resolve(h.issue) };
      if (fn === "claim_sms_send") return Promise.resolve({ data: true, error: null });
      if (fn === "claim_reminder_sms_send") return Promise.resolve({ data: [{ result: "claimed", starts_at: startsAt.toISOString() }], error: null });
      if (fn === "begin_appointment_sms_message") return Promise.resolve({ data: "0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10", error: null });
      return Promise.resolve({ data: null, error: null });
    },
  } as unknown as SupabaseClient;
}
const studio = {
  id: "studio-1",
  name: "Smooth Skin Electrolysis Studio",
  send_confirmation_sms: true,
  send_24h_sms_reminders: true,
  send_2h_sms_reminders: true,
} as unknown as Parameters<typeof sendBookingConfirmationSmsToClient>[0]["studio"];
const client = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null };
let fetchMock: ReturnType<typeof vi.fn>;
const body = () => new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body)).get("Body")!;

beforeEach(() => {
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "a".repeat(40));
  vi.stubEnv("INTAKE_SIGNING_SECRET", "b".repeat(40));
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("TWILIO_ACCOUNT_SID", `AC${"1".repeat(32)}`);
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token");
  vi.stubEnv("TWILIO_FROM_NUMBER", "+15550001111");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://hone.care");
  startsAt = new Date(Date.now() + 3 * 86_400_000);
  intakeExpires = new Date(Date.now() + 14 * 86_400_000);
  manageUrl = `https://hone.care/manage/${generateCancellationToken("3f2b9c1e-8a7d-4c6b-9e5f-1a2b3c4d5e6f", startsAt)}`;
  intakeUrl = `https://hone.care/intake/${generateIntakeToken("7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d", intakeExpires)}`;
  h.issue = { data: true, error: null };
  h.rpcs = [];
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: SID }), { status: 201 })));
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const TZ = "America/Toronto";
const sentUrl = () => body().match(SHORT)?.[0] ?? "https://hone.care/i/unused-short-link-0000";
type Links = { intake: string | null; manage: string | null };
const previews = (links: Links, shortUrl: string) =>
  studioSmsPreviews({
    studioName: studio.name,
    timezone: TZ,
    startsAt,
    invitationExpiresAt: startsAt,
    links: { intakeUrl: links.intake ?? intakeUrl, manageUrl: links.manage, invitationUrl: "https://hone.care/invitation/x", shortUrl },
    intakeReminders: true,
  });
const reminder = (send: typeof send24hReminderSmsToClient, intake: string | null = intakeUrl) =>
  send({
    admin: admin(),
    appointmentId: "appt-1",
    window: { startIso: new Date(Date.now()).toISOString(), endIso: new Date(Date.now() + 5 * 86_400_000).toISOString() },
    timezone: TZ,
    studio,
    client,
    manageUrlFor: () => manageUrl,
    intakeUrl: intake,
  });
const confirm = (intake: string | null) =>
  sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: TZ, studio, client, intakeUrl: intake, manageUrl });

const CASES = [
  { title: "Confirmation, with an intake form", send: () => confirm(intakeUrl) },
  { title: "Confirmation, no intake form", send: () => confirm(null) },
  { title: "Reminder, about 24 hours before, intake form still open", send: () => reminder(send24hReminderSmsToClient) },
  { title: "Reminder, a few hours before, intake form still open", send: () => reminder(send2hReminderSmsToClient) },
  { title: "Reminder, about 24 hours before", send: () => reminder(send24hReminderSmsToClient, null) },
  { title: "Reminder, a few hours before", send: () => reminder(send2hReminderSmsToClient, null) },
] as const;
const pick = (title: string, shortUrl: string) => previews({ intake: intakeUrl, manage: manageUrl }, shortUrl).find((p) => p.title === title)!;

describe("the owner's preview is the text the sender sends", () => {
  it.each(CASES)("$title, after the short-link update: equals the sent text with a short link", async ({ title, send }) => {
    await send();
    expect(body()).toMatch(SHORT);
    expect(pick(title, sentUrl()).after?.body).toBe(body());
  });

  it.each(CASES)("$title, now (0448 not applied, or issuing fails): equals today's sent text", async ({ title, send }) => {
    h.issue = { data: null, error: { code: "PGRST202" } };
    await send();
    expect(body()).not.toMatch(SHORT);
    expect(pick(title, sentUrl()).now.body).toBe(body());
  });

  it("Codex P2: with intake reminders off, the reminder previews carry no intake link, as the sender sends them", () => {
    const off = studioSmsPreviews({
      studioName: studio.name, timezone: TZ, startsAt, invitationExpiresAt: startsAt, links: smsPreviewLinks("https://hone.care", true), intakeReminders: false,
    });
    const titles = off.map((p) => p.title);
    expect(titles).toContain("Reminder, about 24 hours before");
    expect(titles).toContain("Reminder, a few hours before");
    expect(titles.filter((t) => t.includes("intake form still open"))).toEqual([]);
    for (const p of off.filter((x) => x.title.startsWith("Reminder"))) {
      expect(p.now.body).not.toContain("/intake/");
      expect(p.after?.body ?? "").not.toContain("/intake/");
    }
  });

  it("Codex P2: with self-service off, a reminder with no intake form shows no short link, as the sender sends it", () => {
    const off = studioSmsPreviews({
      studioName: studio.name, timezone: TZ, startsAt, invitationExpiresAt: startsAt, links: smsPreviewLinks("https://hone.care", false), intakeReminders: true,
    });
    for (const title of ["Reminder, about 24 hours before", "Reminder, a few hours before"]) {
      const p = off.find((x) => x.title === title)!;
      expect(p.after?.body).toBe(p.now.body);
      expect(p.after?.body).not.toMatch(/\/i\//);
    }
    expect(off.find((x) => x.title === "Reminder, about 24 hours before, intake form still open")!.after?.body).toMatch(/\/i\//);
  });

  it("the example short link has a real short link's length and shape, so the preview's count is the sent count", async () => {
    expect(SMS_PREVIEW_SHORT_ID).toHaveLength(SMS_SHORT_ID_LENGTH);
    expect(isSmsShortId(SMS_PREVIEW_SHORT_ID)).toBe(true);
    await confirm(intakeUrl);
    const preview = studioSmsPreviews({
      studioName: studio.name, timezone: TZ, startsAt, invitationExpiresAt: startsAt, links: smsPreviewLinks("https://hone.care/", true), intakeReminders: true,
    })[0].after!;
    expect(preview.body.replace(SMS_PREVIEW_SHORT_ID, "")).toBe(body().replace(sentUrl().slice(-SMS_SHORT_ID_LENGTH), ""));
    expect(preview.units).toBe(body().length);
    expect(preview.units!).toBeLessThanOrEqual(160);
  });

  it("the example long links have real token lengths, so today's count is close to what is sent", () => {
    const links = smsPreviewLinks("https://hone.care", true);
    expect(new URL(links.manageUrl!).pathname.split("/")[2].length).toBe(new URL(manageUrl).pathname.split("/")[2].length);
    expect(new URL(links.intakeUrl).pathname.split("/")[2].length).toBe(new URL(intakeUrl).pathname.split("/")[2].length);
    expect(new URL(links.invitationUrl).pathname.split("/")[2]).toMatch(/^[0-9a-z]{64}$/);
  });

  it("a studio whose clients cannot manage online sees the intake-only texts the sender sends", async () => {
    const closed = { ...studio, client_self_service_enabled: false } as typeof studio;
    await sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: TZ, studio: closed, client, intakeUrl, manageUrl: null });
    const p = previews({ intake: intakeUrl, manage: null }, sentUrl());
    expect(p[0].after?.body).toBe(body());
  });

  it("Codex P2: with self-service off and intake done, the link-free confirmation is previewed as the sender sends it", async () => {
    const closed = { ...studio, studio_managed_appointments: true } as typeof studio;
    await sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: TZ, studio: closed, client, intakeUrl: null, manageUrl });
    expect(h.rpcs.map((r) => r.fn)).not.toContain("issue_sms_short_link");
    const p = previews({ intake: intakeUrl, manage: null }, "https://hone.care/i/example-link-22-chars0").find((x) => x.title === "Confirmation, no intake form");
    expect(p?.now.body).toBe(body());
    expect(p?.after?.body).toBe(body());
  });

  it("lists the waitlist invitation and the join acknowledgement, which has no short-link version", () => {
    const p = previews({ intake: intakeUrl, manage: manageUrl }, "https://hone.care/i/example-link-22-chars0");
    expect(p.map((x) => x.title)).toEqual([...CASES.map((c) => c.title), "Waitlist invitation to book", "Waitlist: acknowledgement when someone joins"]);
    expect(p.at(-1)!.after).toBeNull();
  });

  it("previewStartsAt lands on a half hour two days out", () => {
    const at = previewStartsAt(new Date("2026-09-28T10:07:13Z"));
    expect(at.toISOString()).toBe("2026-09-30T10:30:00.000Z");
  });

  it("the settings page renders the studio's real name and timezone through the shared preview, now and after", () => {
    const page = readFileSync("app/(app)/settings/studio/text-messages/page.tsx", "utf8");
    expect(page).toContain("studioName: studio.name");
    expect(page).toContain("timezone: studio.timezone");
    expect(page).toContain("links: smsPreviewLinks(getRequiredAppOrigin(), smsManageUrlFor(studio, \"manage\") !== null)");
    expect(page).toContain('label={p.after ? "Now" : "Now and after the short-link update"}');
    expect(page).toContain('label="After the short-link update"');
  });
});
