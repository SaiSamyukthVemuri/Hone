import { describe, expect, it, vi } from "vitest";
import {
  CHANNEL_MODES,
  MODE_COLUMNS,
  MODE_LABELS,
  MODE_NOTIFICATIONS,
  channelMode,
  columnsForMode,
  deliverConfirmation,
  fallbacksClearedBy,
  reminderEmailHeldForText,
  reminderTextRefused,
  smsRefusedBeforeHandoff,
} from "@/lib/messages/channel-mode";
import { STUDIO_SETTINGS } from "@/lib/studio/settings";

const consenting = { phone: "+15555550123", sms_consent_at: "2026-01-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null, archived_at: null };
const fallbackStudio = { send_24h_reminders: true, send_24h_sms_reminders: true, reminder_24h_email_fallback: true };

const START = "2026-12-18T17:00:00Z";

describe("channel modes", () => {
  it("derive today's defaults as they are: email only for confirmation and both reminders", () => {
    const defaults = Object.fromEntries(Object.entries(STUDIO_SETTINGS).map(([k, v]) => [k, (v as { default: unknown }).default]));
    for (const n of MODE_NOTIFICATIONS) expect(channelMode(defaults, n)).toBe("email");
  });

  it("round-trip every mode through its three columns", () => {
    for (const n of MODE_NOTIFICATIONS) for (const m of CHANNEL_MODES) expect(channelMode(columnsForMode(n, m), n)).toBe(m);
  });

  it("only ever set a fallback together with both channels, matching the 0512 CHECK", () => {
    for (const n of MODE_NOTIFICATIONS) {
      for (const m of CHANNEL_MODES) {
        const cols = columnsForMode(n, m);
        const c = MODE_COLUMNS[n];
        if (cols[c.fallback]) expect(cols[c.email] && cols[c.sms]).toBe(true);
      }
    }
  });

  it("ignore a stray fallback flag when one channel is off", () => {
    expect(channelMode({ send_2h_reminders: true, reminder_2h_email_fallback: true }, "reminder_2h")).toBe("email");
  });

  it("have plain labels with no em dash or underscore", () => {
    for (const label of Object.values(MODE_LABELS)) expect(label).not.toMatch(/[—_]/);
  });
});

describe("fallbacksClearedBy", () => {
  it("clears a fallback when either of its channels is turned off", () => {
    expect(fallbacksClearedBy({ send_confirmation_sms: false, send_24h_sms_reminders: true, send_2h_sms_reminders: false })).toEqual({
      confirmation_email_fallback: false,
      reminder_2h_email_fallback: false,
    });
    expect(fallbacksClearedBy({ send_24h_reminders: false })).toEqual({ reminder_24h_email_fallback: false });
  });
  it("clears nothing when channels are turned on or untouched", () => {
    expect(fallbacksClearedBy({ send_confirmation_emails: true, send_intake_reminders: false })).toEqual({});
  });
});

describe("smsRefusedBeforeHandoff", () => {
  it("is true only for a skip before the provider was asked", () => {
    expect(smsRefusedBeforeHandoff({ ok: false, skipped: true, reason: "client_no_consent" })).toBe(true);
    expect(smsRefusedBeforeHandoff({ ok: false, skipped: true, reason: "not_claimed" })).toBe(false);
    expect(smsRefusedBeforeHandoff({ ok: true, messageSid: "SM1" })).toBe(false);
    expect(smsRefusedBeforeHandoff({ ok: false, error: "twilio_500", retryable: true })).toBe(false);
    expect(smsRefusedBeforeHandoff(undefined)).toBe(false);
  });
});

describe("deliverConfirmation", () => {
  it("without a fallback sends the email then the text, as today", async () => {
    const order: string[] = [];
    await deliverConfirmation({
      fallback: false,
      sendEmail: async () => void order.push("email"),
      sendSms: async () => (order.push("sms"), { ok: true as const, messageSid: "SM1" }),
    });
    expect(order).toEqual(["email", "sms"]);
  });
  it("with a fallback sends no email once the text was handed to the provider", async () => {
    const sendEmail = vi.fn(async () => undefined);
    await deliverConfirmation({ fallback: true, sendEmail, sendSms: async () => ({ ok: true as const, messageSid: "SM1" }) });
    await deliverConfirmation({ fallback: true, sendEmail, sendSms: async () => ({ ok: false as const, error: "timeout", retryable: true }) });
    expect(sendEmail).not.toHaveBeenCalled();
  });
  it.each(["texting_limit_reached", "texting_limit_not_read"])("with a fallback sends the email when a text no longer fits the limit (%s)", async (error) => {
    const out = await deliverConfirmation({ fallback: true, sendEmail: async () => "sent", sendSms: async () => ({ ok: false as const, error, retryable: false }) });
    expect(out.email).toBe("sent");
  });
  it("with a fallback sends the email when the text is refused before handoff", async () => {
    const sendEmail = vi.fn(async () => "sent");
    const out = await deliverConfirmation({ fallback: true, sendEmail, sendSms: async () => ({ ok: false as const, skipped: true as const, reason: "client_no_consent" }) });
    expect(sendEmail).toHaveBeenCalledOnce();
    expect(out.email).toBe("sent");
  });
});

describe("reminderEmailHeldForText", () => {
  it("never holds an email when the fallback is off", () => {
    expect(reminderEmailHeldForText({ ...fallbackStudio, reminder_24h_email_fallback: false }, { starts_at: START, client: consenting }, "24h")).toBe(false);
  });
  it("holds the email for a client the text pass will try", () => {
    expect(reminderEmailHeldForText(fallbackStudio, { starts_at: START, client: consenting }, "24h")).toBe(true);
  });
  it("lets the email go at once for a client who cannot get texts", () => {
    expect(reminderEmailHeldForText(fallbackStudio, { starts_at: START, client: { ...consenting, sms_consent_at: null } }, "24h")).toBe(false);
    expect(reminderEmailHeldForText(fallbackStudio, { starts_at: START, client: { ...consenting, phone: "123" } }, "24h")).toBe(false);
  });
  it("releases the email once the text was refused", () => {
    const stamped = { starts_at: START, client: consenting, sms_reminder_24h_fallback_due_at: "2026-12-17T10:00:00Z" };
    expect(reminderEmailHeldForText(fallbackStudio, { ...stamped, sms_reminder_24h_fallback_starts_at: "2026-12-18T17:00:00.000+00:00" }, "24h")).toBe(false);
  });
  it("holds the email again once the appointment moved off the start its stamp was for", () => {
    const stale = { starts_at: START, client: consenting, sms_reminder_24h_fallback_due_at: "2026-12-17T10:00:00Z", sms_reminder_24h_fallback_starts_at: "2026-12-19T17:00:00Z" };
    expect(reminderEmailHeldForText(fallbackStudio, stale, "24h")).toBe(true);
  });
  it("hands over on every refusal, never on a claim conflict, a deferral, a failed read the next run retries, or a reminder that no longer applies", () => {
    for (const kept of ["not_claimed", "already_delivered", "not_confirmed", "outside_window", "not_found", "invalid_input", "reminder_superseded", "reminder_claim_unavailable", "quiet_hours_deferred", "permission_read_failed", "sender_read_failed"]) {
      expect(reminderTextRefused(kept), kept).toBe(false);
    }
    for (const refused of ["studio_toggle_off", "client_opted_out", "client_no_consent", "invalid_phone", "non_production_deployment", "phone_opted_out", "suppression_check_failed", "no_approved_sender", "destination_blocked", "stopped", "no_consent_for_purpose", "needs_fresh_consent", "needs_renewed_consent"]) {
      expect(reminderTextRefused(refused), refused).toBe(true);
    }
  });
});

describe("Codex finding: refusals before the provider was asked", () => {
  it("falls back for errors raised before the request to the provider", () => {
    for (const error of ["sms_destination_unsupported", "sms_fenced_non_production", "twilio_not_configured", "twilio_missing_sender", "sms_render_failed", "texting_limit_reached", "texting_limit_not_read"]) {
      expect(smsRefusedBeforeHandoff({ ok: false, error, retryable: false })).toBe(true);
    }
  });

  it("never falls back once the provider was asked", () => {
    for (const error of ["twilio_http_400", "twilio_http_503", "twilio_timeout", "twilio_unreachable", "twilio_network", "sms_send_exception"]) {
      expect(smsRefusedBeforeHandoff({ ok: false, error, retryable: false })).toBe(false);
    }
  });
});
