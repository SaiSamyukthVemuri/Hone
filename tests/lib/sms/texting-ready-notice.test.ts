import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ record: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: m.record }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.resolve }));
import { OWNER_ONLY_NOTIFICATION_EVENT_TYPES } from "@/lib/notifications/owner-only-events";
import { notifyTextingReady, notifyVerificationNews, verificationNotice, type VerificationNews } from "@/lib/sms/texting-ready-notice";

const notify = () => notifyTextingReady({ admin: {} as never, studioId: "studio", approvalId: "sender-1" });
beforeEach(() => {
  m.record.mockReset();
  m.resolve.mockReset().mockResolvedValue({ ok: true, source: "studio" });
});

it("tells the owner once, with a link to the texting page", async () => {
  expect(await notify()).toBe("told");
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    studioId: "studio", practitionerId: null, eventType: "texting_ready", title: "Texting is ready", href: "/settings/integrations/text-messaging", dedupeKey: "texting_ready:sender-1",
  }));
  for (const type of ["texting_ready", "texting_needs_changes", "texting_update"]) expect(OWNER_ONLY_NOTIFICATION_EVENT_TYPES).toContain(type);
});
it("says nothing while the studio still has no number that may send", async () => {
  m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender" });
  expect(await notify()).toBe("not_sending_yet");
  expect(m.record).not.toHaveBeenCalled();
});
it("a failed check does not lose the notice", async () => {
  m.resolve.mockRejectedValue(new Error("down"));
  expect(await notify()).toBe("checking");
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    eventType: "texting_update", title: "Your number is approved", body: expect.stringContaining("could not confirm"),
    dedupeKey: "texting_update:sender-1:not_sending_yet", practitionerId: null,
  }));
});
it.each(["read_failed", "ambiguous_active_sender"])("retains a pending notice on %s and never claims ready", async (reason) => {
  m.resolve.mockResolvedValue({ ok: false, reason });
  expect(await notify()).toBe("checking");
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    eventType: "texting_update", dedupeKey: "texting_update:sender-1:not_sending_yet",
  }));
});
it("never substitutes a shared route for the number being approved", async () => {
  m.resolve.mockResolvedValue({ ok: true, source: "shared" });
  expect(await notify()).toBe("not_sending_yet");
  expect(m.record).not.toHaveBeenCalled();
});

const BY = "2026-12-29T03:30:00.000Z";
const zoneRead = (answer: () => unknown) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => answer() }) }) }) }) as never;
const NEWS: Array<[VerificationNews, string, string, string]> = [
  [{ kind: "submitted" }, "texting_update", "Texting request sent", "Twilio, our messaging provider, is reviewing it. Reviews typically take 3 to 5 business days."],
  [{ kind: "sent_again" }, "texting_update", "Corrected request sent", "Twilio is reviewing your corrected details. Reviews typically take 3 to 5 business days."],
  [{ kind: "approved_not_sending" }, "texting_update", "Your number is approved", "Texts are not on for your studio yet. Email reminders still go out."],
  [{ kind: "send_again" }, "texting_needs_changes", "You can send your texting request again", "Open text messages to request approval for your number."],
  [{ kind: "refused", correction: { kind: "open", by: BY }, stopped: false }, "texting_needs_changes", "Texting needs changes", "Twilio needs corrected details. Send them by December 28 at 10:30 PM to keep the faster review."],
  [{ kind: "refused", correction: { kind: "open", by: null }, stopped: false }, "texting_needs_changes", "Texting needs changes", "Twilio needs corrected details. See what to correct, then send your request again."],
  [{ kind: "refused", correction: { kind: "late" }, stopped: false }, "texting_needs_changes", "Texting needs changes", "Twilio needs corrected details. You can still send them. The review follows the normal order."],
  [{ kind: "refused", correction: { kind: "with_hone" }, stopped: false }, "texting_needs_changes", "Your number isn't approved yet", "Twilio did not approve your number. Hone has been told and is looking into it. You don't need to do anything."],
  [{ kind: "refused", correction: { kind: "open", by: BY }, stopped: true }, "texting_needs_changes", "Your texting number needs attention", "Texts from your number have stopped. Twilio needs corrected details. Send them by December 28 at 10:30 PM to keep the faster review."],
  [{ kind: "stopped", next: "under_review" }, "texting_needs_changes", "Your texting number needs attention", "Texts from your number have stopped. Twilio is reviewing your number again."],
  [{ kind: "stopped", next: "send_again" }, "texting_needs_changes", "Your texting number needs attention", "Texts from your number have stopped. Open text messages to request approval again."],
  [{ kind: "with_hone", stopped: true }, "texting_needs_changes", "Your texting number needs attention", "Texts from your number have stopped. Hone has been told and is looking into it. You don't need to do anything."],
];
it.each(NEWS)("%j is said in the owner's words", (news, eventType, title, body) => {
  expect(verificationNotice(news, "America/New_York")).toEqual({ eventType, title, body });
  expect(OWNER_ONLY_NOTIFICATION_EVENT_TYPES).toContain(eventType);
});
it("the last day is told in the studio's own time, to the owner alone, once per answer and with a link to the settings", async () => {
  const admin = zoneRead(() => ({ data: { timezone: "America/Los_Angeles" }, error: null }));
  await notifyVerificationNews({ admin, studioId: "studio", decisionId: "sender-1:first", news: { kind: "refused", correction: { kind: "open", by: BY }, stopped: false } });
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    studioId: "studio", practitionerId: null, body: expect.stringContaining("by December 28 at 7:30 PM"), href: "/settings/integrations/text-messaging", dedupeKey: "texting_needs_changes:sender-1:first",
  }));
});
it("an unreadable time zone gives the earliest day, and the notice still goes out", async () => {
  const admin = zoneRead(() => { throw new Error("down"); });
  await notifyVerificationNews({ admin, studioId: "studio", decisionId: "d", news: { kind: "refused", correction: { kind: "open", by: BY }, stopped: false } });
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ body: expect.stringContaining("by December 28 at 5:30 PM") }));
});

it("only a refusal the owner can correct is called 'Texting needs changes': the reminders of 0661 read that title", () => {
  const title = (news: VerificationNews) => verificationNotice(news, null).title;
  expect(title({ kind: "refused", correction: { kind: "open", by: null }, stopped: false })).toBe("Texting needs changes");
  expect(title({ kind: "refused", correction: { kind: "late" }, stopped: false })).toBe("Texting needs changes");
  expect(title({ kind: "refused", correction: { kind: "with_hone" }, stopped: false })).not.toBe("Texting needs changes");
  expect(title({ kind: "with_hone", stopped: false })).not.toBe("Texting needs changes");
  expect(readFileSync("supabase/migrations/0661_texting_setup_emails.sql", "utf8")).toContain("told.title = 'Texting needs changes'");
});

it.each([
  ["the texts that are on", () => ({ data: { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: false }, error: null }), "Now on: booking confirmations and 24-hour reminders. Clients who agreed to texts get them. You can change this any time."],
  ["nothing it could not read", () => ({ data: null, error: { code: "XX000" } }), "Choose which texts your clients get."],
])("the notice, and so the owner's email, names %s", async (_name, answer, body) => {
  await notifyTextingReady({ admin: zoneRead(answer), studioId: "studio", approvalId: "sender-1" });
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ eventType: "texting_ready", body }));
});
