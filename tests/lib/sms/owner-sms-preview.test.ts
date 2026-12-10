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
import { SMS_PREVIEW_SHORT_ID, previewStartsAt, smsPreviewShortUrl, studioSmsPreviews } from "@/lib/sms/preview";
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
const sentUrl = () => body().match(SHORT)![0];
const previews = (shortUrl: string) => studioSmsPreviews({ studioName: studio.name, timezone: TZ, startsAt, shortUrl });
const reminder = (send: typeof send24hReminderSmsToClient, intake: string | null) =>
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

describe("the owner's preview is the exact text the sender sends", () => {
  it("confirmation with an intake form", async () => {
    await sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: TZ, studio, client, intakeUrl, manageUrl });
    expect(previews(sentUrl())[0].body).toBe(body());
  });

  it("confirmation without an intake form", async () => {
    await sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: TZ, studio, client, intakeUrl: null, manageUrl });
    expect(previews(sentUrl())[1].body).toBe(body());
  });

  it("24-hour reminder", async () => {
    await reminder(send24hReminderSmsToClient, intakeUrl);
    expect(previews(sentUrl())[2].body).toBe(body());
  });

  it("2-hour reminder", async () => {
    await reminder(send2hReminderSmsToClient, intakeUrl);
    expect(previews(sentUrl())[3].body).toBe(body());
  });

  it("the example link has a real short link's length and shape, so the preview's length is the sent length", async () => {
    expect(SMS_PREVIEW_SHORT_ID).toHaveLength(SMS_SHORT_ID_LENGTH);
    expect(isSmsShortId(SMS_PREVIEW_SHORT_ID)).toBe(true);
    await sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: TZ, studio, client, intakeUrl, manageUrl });
    const preview = previews(smsPreviewShortUrl("https://hone.care/"))[0];
    expect(preview.body.replace(SMS_PREVIEW_SHORT_ID, "")).toBe(body().replace(sentUrl().slice(-SMS_SHORT_ID_LENGTH), ""));
    expect(preview.units).toBe(body().length);
    expect(preview.units!).toBeLessThanOrEqual(160);
  });

  it("a studio whose clients cannot manage online sees the intake-only text the sender sends", async () => {
    const closed = { ...studio, client_self_service_enabled: false } as typeof studio;
    await sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: TZ, studio: closed, client, intakeUrl, manageUrl: null });
    const p = studioSmsPreviews({ studioName: studio.name, timezone: TZ, startsAt, shortUrl: sentUrl(), manageLink: false });
    expect(p.map((x) => x.title)).not.toContain("Confirmation, no intake form");
    expect(p[0].body).toBe(body());
  });

  it("previewStartsAt lands on a half hour two days out", () => {
    const at = previewStartsAt(new Date("2026-09-28T10:07:13Z"));
    expect(at.toISOString()).toBe("2026-09-30T10:30:00.000Z");
  });

  it("the settings page renders the studio's real name and timezone through the shared preview", () => {
    const page = readFileSync("app/(app)/settings/studio/text-messages/page.tsx", "utf8");
    expect(page).toContain("studioName: studio.name");
    expect(page).toContain("timezone: studio.timezone");
    expect(page).toContain("shortUrl: smsPreviewShortUrl(getRequiredAppOrigin())");
  });
});
