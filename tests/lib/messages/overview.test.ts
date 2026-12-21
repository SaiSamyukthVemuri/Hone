import { describe, expect, it } from "vitest";
import { TEMPLATES } from "@/lib/email/render/registry";
import { buildMessagesOverview, reminderOutcome, type OverviewStudio } from "@/lib/messages/overview";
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

  it("lists every template Hone sends, except the reminder, which has its own section", () => {
    const o = buildMessagesOverview(defaults);
    const shown = new Set([...o.required, ...o.optional, o.intakeReminder].map((r) => r.templateKey).filter(Boolean));
    shown.add(o.reminderTemplate);
    const inUse = Object.values(TEMPLATES).filter((t) => !t.notSentYet).map((t) => t.key);
    expect([...shown].sort()).toEqual(inUse.sort());
  });

  it("lists the confirmation email as optional because the studio can switch it off, and says so when off", () => {
    expect(buildMessagesOverview(defaults).optional.find((r) => r.id === "booking_confirmation")?.email?.status).toBe("on");
    const o = buildMessagesOverview({ ...defaults, send_confirmation_emails: false });
    expect(o.required.find((r) => r.id === "booking_confirmation")).toBeUndefined();
    const row = o.optional.find((r) => r.id === "booking_confirmation")!;
    expect(row.email).toEqual({ status: "off", switchKey: "send_confirmation_emails" });
    expect(row.note).toMatch(/Turned off for your studio/);
  });

  it("says the new email designs are active only when the studio's own switch is set", () => {
    expect(buildMessagesOverview(defaults).templatesActive, "0506 not applied, so the column is absent").toBe(false);
    expect(buildMessagesOverview({ ...defaults, email_templates_activated_at: null }).templatesActive).toBe(false);
    expect(buildMessagesOverview({ ...defaults, email_templates_activated_at: "2026-12-20T00:00:00Z" }).templatesActive).toBe(true);
  });

  it("once active, says the waitlist confirmation still uses Hone's own wording", () => {
    const note = (s: OverviewStudio) => buildMessagesOverview(s).required.find((r) => r.id === "waitlist_confirmation")!.note;
    expect(note(defaults)).toBeNull();
    expect(note({ ...defaults, email_templates_activated_at: "2026-12-20T00:00:00Z" })).toMatch(/still get Hone's own wording/);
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
    expect(o.timings[0]!.outcome).toBe(reminderOutcome(true, true));
    expect(o.required.find((r) => r.id === "waitlist_invitation")!.text?.status).toBe("on");
  });
});

describe("reminderOutcome", () => {
  it("states who gets what for each combination, with no em dash", () => {
    const all = [reminderOutcome(true, true), reminderOutcome(true, false), reminderOutcome(false, true), reminderOutcome(false, false)];
    expect(all[0]).toBe("Clients who agreed to texts get an email and a text. Everyone else gets the email.");
    expect(all[3]).toBe("No reminder is sent at this time.");
    expect(new Set(all).size).toBe(4);
    for (const s of all) expect(s).not.toContain("—");
  });
});

describe("Codex findings on #2328", () => {
  it("does not promise an always-sent moved email when the confirmation switch is off", () => {
    const moved = (s: OverviewStudio) => [...buildMessagesOverview(s).required, ...buildMessagesOverview(s).optional].find((r) => r.id === "appointment_rescheduled")!;
    expect(moved(defaults).email?.status).toBe("always");
    const off = moved({ ...defaults, send_confirmation_emails: false });
    expect(off.email?.status).not.toBe("always");
    expect(off.note).toBe("Sent when your team moves an appointment. A client who moves their own appointment gets no email while the booking confirmation is off.");
  });

  it("says the intake reminder still goes when appointment reminders are off", () => {
    const o = buildMessagesOverview({ ...defaults, send_2h_reminders: false, send_intake_reminders: true });
    expect(o.timings[1]!.outcome).toBe("No appointment reminder is sent at this time. Clients with an unfinished intake form still get the intake reminder email.");
    const textOnly = buildMessagesOverview({ ...defaults, send_2h_reminders: false, send_2h_sms_reminders: true, send_intake_reminders: true });
    expect(textOnly.timings[1]!.outcome).toBe("Only clients who agreed to texts are reminded, by text. Clients with an unfinished intake form still get the intake reminder email.");
    const quiet = buildMessagesOverview({ ...defaults, send_2h_reminders: false, send_intake_reminders: false });
    expect(quiet.timings[1]!.outcome).toBe("No reminder is sent at this time.");
  });
});

describe("Codex finding: postcare service overrides", () => {
  const postcare = (mode: OverviewStudio["postcare_delivery_mode"]) =>
    [...buildMessagesOverview({ ...defaults, postcare_delivery_mode: mode }).optional].find((r) => r.id === "postcare")!;

  it("calls the manual setting the studio default and names the service override", () => {
    expect(postcare("manual").note).toBe("Studio default: your team sends it. A service set to send postcare automatically still sends it on completion.");
  });

  it("calls the automatic setting the studio default and names the service override", () => {
    expect(postcare("auto_on_complete").note).toBe("Studio default: sent automatically. A service set to manual waits for your team to send it.");
  });
});
