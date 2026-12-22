import { describe, expect, it } from "vitest";
import { REMINDER_TEXT_REFUSALS } from "@/lib/messages/channel-mode";
import { SENDER_STATUSES, type SenderApproval } from "@/lib/sms/sender-status";
import type { SharedNumberState } from "@/lib/sms/shared-number-setup";
import { textingOverview, type TextingFacts, type TextingState } from "@/lib/sms/texting-overview";

const OWN = "+16045550100";
const SHARED = "+16045550199";
const ON: TextingFacts["switches"] = {
  send_confirmation_emails: true, send_24h_reminders: true, send_2h_reminders: true, send_intake_reminders: true,
  send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true, send_waitlist_invitation_sms: false,
};
const OFF: TextingFacts["switches"] = { ...ON, send_confirmation_sms: false, send_24h_sms_reminders: false, send_2h_sms_reminders: false };
const FALLBACK: TextingFacts["switches"] = { ...ON, confirmation_email_fallback: true, reminder_24h_email_fallback: true, reminder_2h_email_fallback: true };

const own = (over: Partial<TextingFacts> = {}): TextingFacts => ({
  country: "CA", sender: { status: "active", phoneNumber: OWN }, approval: "approved", registrationForm: true,
  shared: { kind: "not_requested" }, route: { kind: "own", phone: OWN }, pause: "not_paused", delivery: "live", switches: ON, ...over,
});
const shared = (over: Partial<TextingFacts> = {}): TextingFacts =>
  own({ sender: null, approval: "pending", shared: { kind: "approved" }, route: { kind: "shared", phone: SHARED }, ...over });
const unset = (over: Partial<TextingFacts> = {}): TextingFacts => shared({ shared: { kind: "not_requested" }, route: { kind: "none" }, ...over });
const words = (facts: TextingFacts) => {
  const o = textingOverview(facts);
  return [o.headline, o.summary, o.approval.label, ...o.steps.flatMap((s) => [s.text, s.link?.label ?? ""]), ...o.messages.flatMap((m) => [m.label, m.when, m.email])].join(" ");
};

const APPROVALS: SenderApproval[] = ["approved", "pending", "not_filed", "needs_changes", "rejected", "suspended", "paused", "unknown"];
const SHARED_STATES: SharedNumberState[] = [
  { kind: "not_requested" }, { kind: "awaiting_approval", requestedAt: "2026-12-20T00:00:00Z" }, { kind: "declined", reason: null }, { kind: "approved" }, { kind: "unreadable" },
];
const SENDERS: TextingFacts["sender"][] = ["unreadable", null, ...SENDER_STATUSES.map((status) => ({ status, phoneNumber: OWN })), { status: "active", phoneNumber: "+16045550111" }];
const ROUTES: TextingFacts["route"][] = [{ kind: "own", phone: OWN }, { kind: "shared", phone: SHARED }, { kind: "none" }, { kind: "unreadable" }];

function* everyCombination(): Generator<TextingFacts> {
  for (const sender of SENDERS) for (const approval of APPROVALS) for (const sharedState of SHARED_STATES) for (const route of ROUTES)
    for (const pause of ["paused", "not_paused", "unknown"] as const) for (const delivery of ["live", "practice", "held_on_this_site", "not_connected"] as const)
      for (const country of ["CA", "US", "missing", "read_failed"] as const) for (const switches of [ON, OFF])
        yield { sender, approval, shared: sharedState, route, pause, delivery, country, switches, registrationForm: false };
}

function everyGateOpen(f: TextingFacts): boolean {
  if (f.pause !== "not_paused" || f.delivery !== "live" || f.switches !== ON || f.sender === "unreadable") return false;
  if (f.route.kind === "own") return f.sender?.status === "active" && f.sender.phoneNumber === OWN && f.approval === "approved";
  return f.route.kind === "shared" && f.shared.kind === "approved" && f.country === "CA";
}

describe("every gate combination", () => {
  it("reads as on exactly when every gate is open, and never otherwise", () => {
    let on = 0;
    let total = 0;
    const wrong: TextingFacts[] = [];
    for (const facts of everyCombination()) {
      total += 1;
      const o = textingOverview(facts);
      const claimsOn = o.state === "active" || o.delivers || /texting is on/i.test(o.headline) || /get them from/.test(o.summary);
      if (claimsOn !== everyGateOpen(facts)) wrong.push(facts);
      if (claimsOn) on += 1;
      if (o.state !== "active" && o.state !== "practice" && o.steps.length === 0) wrong.push(facts);
    }
    expect(wrong.slice(0, 3)).toEqual([]);
    expect(total).toBe(SENDERS.length * APPROVALS.length * SHARED_STATES.length * ROUTES.length * 3 * 4 * 4 * 2);
    expect(on).toBeGreaterThan(0);
  });

  it.each<[string, TextingFacts, TextingState]>([
    ["own number, all open", own(), "active"],
    ["shared number, all open", shared(), "active"],
    ["paused", own({ pause: "paused" }), "paused"],
    ["pause unreadable", own({ pause: "unknown" }), "unavailable"],
    ["sender unreadable", own({ sender: "unreadable" }), "unavailable"],
    ["resolver unreadable", own({ route: { kind: "unreadable" } }), "unavailable"],
    ["approval on record but the resolver refuses", own({ route: { kind: "none" } }), "not_live_yet"],
    ["resolver and record disagree", own({ approval: "pending" }), "unavailable"],
    ["every switch off", own({ switches: OFF }), "messages_off"],
    ["simulated site", own({ delivery: "practice" }), "practice"],
    ["fenced site", own({ delivery: "held_on_this_site" }), "not_live_yet"],
    ["no provider account", own({ delivery: "not_connected" }), "not_live_yet"],
    ["shared route for a US studio", shared({ country: "US" }), "unavailable"],
    ["shared state unreadable", shared({ shared: { kind: "unreadable" } }), "unavailable"],
    ["nothing started, switches on", unset(), "not_set_up"],
    ["shared requested", unset({ shared: { kind: "awaiting_approval", requestedAt: "2026-12-20T00:00:00Z" } }), "waiting_for_approval"],
    ["shared declined", unset({ shared: { kind: "declined", reason: null } }), "declined"],
    ["shared approved but refused", unset({ shared: { kind: "approved" } }), "not_live_yet"],
    ["provisioning", unset({ sender: { status: "provisioning", phoneNumber: null } }), "setting_up"],
    ["setup error", unset({ sender: { status: "error", phoneNumber: null } }), "setup_stopped"],
    ["suspended", unset({ sender: { status: "suspended", phoneNumber: OWN } }), "suspended"],
    ["not filed", unset({ sender: { status: "awaiting_verification", phoneNumber: OWN }, approval: "not_filed" }), "details_needed"],
    ["carrier reviewing", unset({ sender: { status: "active", phoneNumber: OWN }, approval: "pending" }), "waiting_for_approval"],
    ["carrier wants changes", unset({ sender: { status: "active", phoneNumber: OWN }, approval: "needs_changes" }), "changes_needed"],
    ["carrier refused", unset({ sender: { status: "active", phoneNumber: OWN }, approval: "rejected" }), "changes_needed"],
    ["released number", unset({ sender: { status: "released", phoneNumber: OWN } }), "not_set_up"],
  ])("%s", (_name, facts, state) => {
    expect(textingOverview(facts).state).toBe(state);
  });
});

describe("the next step", () => {
  it("points a studio with a missing country at the country page first", () => {
    expect(textingOverview(unset({ country: "missing" })).steps[0].link?.href).toBe("/settings/payments/country");
  });
  it("offers the shared number to Canadian studios only", () => {
    expect(textingOverview(unset({ country: "CA" })).steps[0].text).toMatch(/shared number/);
    expect(textingOverview(unset({ country: "US" })).steps[0].text).not.toMatch(/shared/);
  });
  it("sends a number without a form on the page to Hone support", () => {
    const local = unset({ sender: { status: "active", phoneNumber: OWN }, approval: "rejected", registrationForm: false });
    expect(textingOverview(local).steps[0]).toMatchObject({ link: null, text: expect.stringMatching(/Hone support/) });
  });
  it("keeps the shared number on while the studio's own number is still in review", () => {
    const o = textingOverview(shared({ sender: { status: "active", phoneNumber: OWN }, approval: "pending" }));
    expect(o).toMatchObject({ state: "active", number: { kind: "shared", phone: SHARED } });
    expect(o.steps).toEqual([expect.objectContaining({ who: "carrier" })]);
  });
  it("shows the reason Hone declined", () => {
    expect(textingOverview(unset({ shared: { kind: "declined", reason: "Name does not match." } })).summary).toContain("Name does not match.");
  });
});

describe("which email still goes out", () => {
  const line = (facts: TextingFacts, id: string) => textingOverview(facts).messages.find((m) => m.id === id)?.email;
  it("email and text: the email never depends on the text", () => {
    for (const facts of [own(), unset()]) for (const id of ["confirmation", "reminder_24h", "reminder_2h"]) expect(line(facts, id)).toMatch(/every client with an email address/);
  });
  it("email off: says no email goes, and names the intake email only when it is on", () => {
    const off = { ...ON, send_confirmation_emails: false, send_24h_reminders: false };
    expect(line(unset({ switches: off }), "confirmation")).toBe("Confirmation emails are off.");
    expect(line(unset({ switches: off }), "reminder_24h")).toMatch(/emails are off\. Clients with an unfinished intake form/);
    expect(line(unset({ switches: { ...off, send_intake_reminders: false } }), "reminder_24h")).toBe("24-hour reminder emails are off.");
  });
  it("text with email fallback: the confirmation email replaces a refused text", () => {
    expect(line(unset({ switches: FALLBACK }), "confirmation")).toBe("The email goes out instead.");
    expect(line(own({ switches: FALLBACK }), "confirmation")).toMatch(/only when the text can't be sent/);
  });
  it("text with email fallback and no number: the reminder job holds the email, so the owner is told and given the fix", () => {
    expect(REMINDER_TEXT_REFUSALS.has("no_approved_sender")).toBe(false);
    expect(REMINDER_TEXT_REFUSALS.has("sender_read_failed")).toBe(false);
    const facts = unset({ switches: FALLBACK });
    expect(line(facts, "reminder_24h")).toMatch(/get no reminder right now/);
    expect(textingOverview(facts).steps.at(-1)?.link?.href).toBe("/settings/messages");
  });
  it("a fenced site refuses before the number check, and that refusal does hand the reminder to email", () => {
    expect(REMINDER_TEXT_REFUSALS.has("non_production_deployment")).toBe(true);
    expect(line(unset({ switches: FALLBACK, delivery: "held_on_this_site" }), "reminder_24h")).toBe("The email goes out instead.");
  });
  it("waitlist emails do not depend on the text", () => {
    expect(line(unset(), "waitlist")).toBe("The waitlist email goes out either way.");
  });
});

describe("wording", () => {
  it("uses no provider jargon, price or em dash in any state", () => {
    const seen = new Set<string>();
    for (const facts of everyCombination()) {
      if (facts.pause === "unknown" || facts.country === "read_failed") continue;
      seen.add(words(facts));
    }
    for (const text of seen) expect(text).not.toMatch(/twilio|campaign|A2P|10DLC|SID|webhook|allowlist|provision|\bfee\b|\$|—/i);
  });
});
