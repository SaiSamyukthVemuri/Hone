import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: async () => ({ ok: true, suppressed: false }) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
import { sendBookingConfirmationSmsToClient, send24hReminderSmsToClient } from "@/lib/sms/send-appointment";
import { generateCancellationToken } from "@/lib/booking/tokens";
import { generateAppointmentToken } from "@/lib/booking/appointment-token";
import { generateIntakeToken } from "@/lib/intake/tokens";
import { openSmsShortLink } from "@/lib/sms/short-links";
import { buildBookingConfirmationSms } from "@/lib/sms/templates";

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
  name: "Example Studio",
  send_confirmation_sms: true,
  send_24h_sms_reminders: true,
  send_2h_sms_reminders: true,
} as unknown as Parameters<typeof sendBookingConfirmationSmsToClient>[0]["studio"];
const client = { phone: "604-555-0199", sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null };
let fetchMock: ReturnType<typeof vi.fn>;
const body = () => new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body)).get("Body")!;
const issues = () => h.rpcs.filter((c) => c.fn === "issue_sms_short_link").map((c) => c.args);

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

const confirm = (over: Partial<Parameters<typeof sendBookingConfirmationSmsToClient>[0]> = {}) =>
  sendBookingConfirmationSmsToClient({ admin: admin(), appointmentId: "appt-1", startsAt, timezone: "America/Toronto", studio, client, intakeUrl, manageUrl, ...over });

describe("appointment texts carry short links once 0448 exists", () => {
  it("the confirmation carries ONE https short link and neither token; it opens to both pages, each until its own token expires", async () => {
    expect(await confirm()).toEqual({ ok: true, messageSid: SID });
    const text = body();
    const found = [...text.matchAll(SHORT)];
    expect(found).toHaveLength(1);
    expect(text).not.toContain("/manage/");
    expect(text).not.toContain("/intake/");
    expect(text.length).toBeLessThanOrEqual(160);
    expect(text.endsWith(" Do not reply here except STOP to opt out.")).toBe(true);
    expect(text.startsWith("Example Studio: ")).toBe(true);
    expect(issues()).toEqual([
      expect.objectContaining({ p_studio_id: "studio-1", p_purpose: "appointment", p_expires_at: intakeExpires.toISOString() }),
    ]);
    const row = { purpose: "appointment", nonce: issues()[0].p_nonce, ciphertext: issues()[0].p_ciphertext };
    expect(openSmsShortLink(found[0][1], row)?.destinations).toEqual([
      { kind: "intake", path: new URL(intakeUrl).pathname },
      { kind: "manage", path: new URL(manageUrl).pathname },
    ]);
    expect(openSmsShortLink(found[0][1], row, startsAt.getTime() + 1)?.destinations).toEqual([{ kind: "intake", path: new URL(intakeUrl).pathname }]);
    const order = h.rpcs.map((c) => c.fn);
    expect(order.indexOf("issue_sms_short_link")).toBeGreaterThan(order.indexOf("claim_sms_send"));
  });

  it("an online booking, portal rebook or reschedule confirmation, whose manage link carries a random unsigned token, also goes out with ONE short link that expires at the appointment's start", async () => {
    const randomManage = `https://hone.care/manage/${generateAppointmentToken()}`;
    expect(await confirm({ manageUrl: randomManage })).toEqual({ ok: true, messageSid: SID });
    const found = [...body().matchAll(SHORT)];
    expect(found).toHaveLength(1);
    expect(body()).not.toContain("/manage/");
    expect(body()).not.toContain("/intake/");
    expect(issues()).toEqual([expect.objectContaining({ p_purpose: "appointment", p_expires_at: intakeExpires.toISOString() })]);
    const row = { purpose: "appointment", nonce: issues()[0].p_nonce, ciphertext: issues()[0].p_ciphertext };
    expect(openSmsShortLink(found[0][1], row)?.destinations).toEqual([
      { kind: "intake", path: new URL(intakeUrl).pathname },
      { kind: "manage", path: new URL(randomManage).pathname },
    ]);
    expect(openSmsShortLink(found[0][1], row, startsAt.getTime() + 1)?.destinations).toEqual([{ kind: "intake", path: new URL(intakeUrl).pathname }]);
  });

  it("a manage-only confirmation with a random unsigned token gets a manage short link that expires at the appointment's start", async () => {
    await confirm({ intakeUrl: null, manageUrl: `https://hone.care/manage/${generateAppointmentToken()}` });
    expect([...body().matchAll(SHORT)]).toHaveLength(1);
    expect(issues()).toEqual([expect.objectContaining({ p_purpose: "manage", p_expires_at: startsAt.toISOString() })]);
  });

  it("a signed manage token that expires before the appointment caps the short link at the token's own expiry", async () => {
    const earlier = new Date(startsAt.getTime() - 3_600_000);
    await confirm({ intakeUrl: null, manageUrl: `https://hone.care/manage/${generateCancellationToken("3f2b9c1e-8a7d-4c6b-9e5f-1a2b3c4d5e6f", earlier)}` });
    expect(issues()).toEqual([expect.objectContaining({ p_purpose: "manage", p_expires_at: earlier.toISOString() })]);
  });

  it("issues nothing for a text the consent gate skips", async () => {
    const r = await confirm({ client: { ...client, sms_consent_at: null } });
    expect(r).toMatchObject({ ok: false, skipped: true });
    expect(issues()).toEqual([]);
  });

  it("sends today's exact text, both long links, when issuing fails (0448 not applied)", async () => {
    h.issue = { data: null, error: { code: "PGRST202" } };
    await confirm();
    expect(body()).toBe(buildBookingConfirmationSms({ studioName: "Example Studio", startsAt, timezone: "America/Toronto", intakeUrl, manageUrl }));
    expect(body()).toContain(manageUrl);
    expect(body()).toContain(intakeUrl);
  });

  it("a manage-only confirmation uses a manage short link that redirects straight to the manage page", async () => {
    await confirm({ intakeUrl: null });
    expect([...body().matchAll(SHORT)]).toHaveLength(1);
    expect(issues()).toEqual([expect.objectContaining({ p_purpose: "manage", p_expires_at: startsAt.toISOString() })]);
  });

  it("a reminder reports the intake link as included when it went out short", async () => {
    const r = await send24hReminderSmsToClient({
      admin: admin(),
      appointmentId: "appt-1",
      window: { startIso: new Date(Date.now()).toISOString(), endIso: new Date(Date.now() + 5 * 86_400_000).toISOString() },
      timezone: "America/Toronto",
      studio,
      client,
      manageUrlFor: () => manageUrl,
      intakeUrl,
    });
    expect(r).toEqual({ ok: true, messageSid: SID, intakeLinkIncluded: true });
    expect([...body().matchAll(SHORT)]).toHaveLength(1);
    expect(body()).toContain("Intake & manage: https://hone.care/i/");
  });
});
