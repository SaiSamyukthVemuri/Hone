import { describe, expect, it } from "vitest";
import { TEMPLATES } from "@/lib/email/render/registry";
import { buildMessagesOverview, reminderOutcome, sampleTexts, type OverviewStudio } from "@/lib/messages/overview";
import { CHANNEL_MODES } from "@/lib/messages/channel-mode";
import { STUDIO_SETTINGS } from "@/lib/studio/settings";

const defaults: OverviewStudio = {
  send_confirmation_emails: STUDIO_SETTINGS.send_confirmation_emails.default,
  send_24h_reminders: STUDIO_SETTINGS.send_24h_reminders.default,
  send_2h_reminders: STUDIO_SETTINGS.send_2h_reminders.default,
  send_intake_reminders: STUDIO_SETTINGS.send_intake_reminders.default,
  send_confirmation_sms: STUDIO_SETTINGS.send_confirmation_sms.default,
  send_24h_sms_reminders: STUDIO_SETTINGS.send_24h_sms_reminders.default,
  send_2h_sms_reminders: STUDIO_SETTINGS.send_2h_sms_reminders.default,
  send_waitlist_invitation_sms: STUDIO_SETTINGS.send_waitlist_invitation_sms.default,
  postcare_delivery_mode: "manual",
  confirmation_email_fallback: false,
  reminder_24h_email_fallback: false,
  reminder_2h_email_fallback: false,
};

describe("buildMessagesOverview", () => {
  it("shows a new studio's real defaults: email reminders on, texts off, postcare manual", () => {
    const o = buildMessagesOverview(defaults);
    expect(o.timings.map((t) => [t.id, t.email.status, t.text.status])).toEqual([
      ["24h", "on", "off"],
      ["2h", "on", "off"],
    ]);
    expect(o.intakeReminder.email?.status).toBe("on");
    const postcare = o.optional.find((r) => r.id === "postcare")!;
    expect(postcare.email?.status).toBe("off");
  });

  it("takes names, triggers and required/optional from the email template registry", () => {
    const o = buildMessagesOverview(defaults);
    for (const row of [...o.required, ...o.optional, o.intakeReminder]) {
      if (!row.templateKey) continue;
      const def = TEMPLATES[row.templateKey];
      expect(row.name).toBe(def.label);
      expect(row.when).toBe(def.trigger);
      expect(row.requirement).toBe(row.email?.switchKey ? "optional" : def.requirement);
    }
  });

  it("lists every template except the reminder, which has its own section", () => {
    const o = buildMessagesOverview(defaults);
    const shown = new Set([...o.required, ...o.optional, o.intakeReminder].map((r) => r.templateKey).filter(Boolean));
    shown.add(o.reminderTemplate);
    expect([...shown].sort()).toEqual(Object.keys(TEMPLATES).sort());
  });

  it("lists the confirmation email as optional because the studio can switch it off, and says so when off", () => {
    expect(buildMessagesOverview(defaults).optional.find((r) => r.id === "booking_confirmation")?.email?.status).toBe("on");
    const o = buildMessagesOverview({ ...defaults, send_confirmation_emails: false });
    expect(o.required.find((r) => r.id === "booking_confirmation")).toBeUndefined();
    const row = o.optional.find((r) => r.id === "booking_confirmation")!;
    expect(row.email).toEqual({ status: "off", switchKey: "send_confirmation_emails" });
    expect(row.note).toMatch(/Turned off for your studio/);
  });

  it("says the new email designs are not active, because no send path uses them yet", () => {
    expect(buildMessagesOverview(defaults).templatesActive).toBe(false);
  });

  it("shows the missed-appointment email as not available, never as on", () => {
    const row = buildMessagesOverview(defaults).optional.find((r) => r.id === "appointment_missed")!;
    expect(row.email?.status).toBe("not_available");
  });

  it("offers inline switches only for the four allowlisted email columns", () => {
    const o = buildMessagesOverview(defaults);
    const keys = [...o.timings.map((t) => t.email), ...[...o.required, ...o.optional, o.intakeReminder].map((r) => r.email)]
      .map((e) => e?.switchKey)
      .filter(Boolean)
      .sort();
    expect(keys).toEqual(["send_24h_reminders", "send_2h_reminders", "send_confirmation_emails", "send_intake_reminders"]);
  });

  it("reflects texts that are on, and waitlist texts from their own setting", () => {
    const o = buildMessagesOverview({ ...defaults, send_24h_sms_reminders: true, send_waitlist_invitation_sms: true });
    expect(o.timings[0]!.text.status).toBe("on");
    expect(o.timings[0]!.outcome).toBe(reminderOutcome("both"));
    expect(o.timings[0]!.mode.value).toBe("both");
    expect(o.required.find((r) => r.id === "waitlist_invitation")!.text?.status).toBe("on");
  });
});

describe("reminderOutcome", () => {
  it("states who gets what for each mode, with no em dash", () => {
    const all = CHANNEL_MODES.map((m) => reminderOutcome(m));
    expect(reminderOutcome("both")).toBe("Clients who agreed to texts get an email and a text. Everyone else gets the email.");
    expect(reminderOutcome("sms_email_fallback")).toBe("Clients who agreed to texts get a text. Everyone else, and anyone the text can't reach, gets the email.");
    expect(reminderOutcome("off")).toBe("No reminder is sent at this time.");
    expect(new Set(all).size).toBe(CHANNEL_MODES.length);
    for (const s of all) expect(s).not.toContain("\u2014");
  });
});

describe("channel modes on the overview", () => {
  it("derives today's defaults: confirmation and reminders by email only", () => {
    const o = buildMessagesOverview(defaults);
    expect(o.timings.map((t) => t.mode.value)).toEqual(["email", "email"]);
    expect(o.optional.find((r) => r.id === "booking_confirmation")!.mode?.value).toBe("email");
  });

  it("shows a fallback only when both channels are on", () => {
    const o = buildMessagesOverview({ ...defaults, send_2h_sms_reminders: true, reminder_2h_email_fallback: true });
    expect(o.timings[1]!.mode.value).toBe("sms_email_fallback");
    expect(buildMessagesOverview({ ...defaults, reminder_2h_email_fallback: true }).timings[1]!.mode.value).toBe("email");
  });

  it("builds a sample text for each mode-controlled message, using the studio name", () => {
    const o = buildMessagesOverview({ ...defaults, name: "Ink Room", timezone: "America/Chicago" });
    expect(o.timings[0]!.mode.sampleText).toContain("Reminder from Ink Room");
    expect(o.optional.find((r) => r.id === "booking_confirmation")!.mode?.sampleText).toContain("Ink Room: confirmed for");
    expect(sampleTexts("A", "UTC").reminder_2h).toContain("Today's appointment with A");
  });
});
