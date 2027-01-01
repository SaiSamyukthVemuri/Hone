import { readFileSync } from "node:fs";
import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ record: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: m.record }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.resolve }));
import { OWNER_ONLY_NOTIFICATION_EVENT_TYPES } from "@/lib/notifications/owner-only-events";
import { notifySendingOpened, notifyTextingReady, notifyVerificationNews, verificationNotice, type VerificationNews } from "@/lib/sms/texting-ready-notice";

const studioId = "3727f916-346f-462f-8fc0-27764b13569f";
const ordinary = async () => ({ data: "ordinary", error: null });
const notify = () => notifyTextingReady({ admin: { rpc: ordinary } as never, studioId, approvalId: "sender-1" });
beforeEach(() => {
  m.record.mockReset();
  m.resolve.mockReset().mockResolvedValue({ ok: true, source: "studio" });
});

it("tells the owner once, with a link to the texting page", async () => {
  expect(await notify()).toBe("told");
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    studioId, practitionerId: null, eventType: "texting_ready", title: "Texting is ready", href: "/settings/integrations/text-messaging", dedupeKey: "texting_ready:sender-1",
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
  expect(verificationNotice({ kind: "approved_not_sending" }, "America/Toronto").body).toBe(
    "Texts from this number are not on yet. Your email settings stay the same.",
  );
});

const BY = "2026-12-29T03:30:00.000Z";
const zoneRead = (answer: () => unknown) => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => answer() }) }) }) }) as never;
const NEWS: Array<[VerificationNews, string, string, string]> = [
  [{ kind: "submitted" }, "texting_update", "Texting request sent", "Twilio, our messaging provider, is reviewing it. Reviews typically take 3 to 5 business days."],
  [{ kind: "sent_again" }, "texting_update", "Corrected request sent", "Twilio is reviewing your corrected details. Reviews typically take 3 to 5 business days."],
  [{ kind: "approved_not_sending" }, "texting_update", "Your number is approved", "Texts from this number are not on yet. Your email settings stay the same."],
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
  await notifyTextingReady({ admin: Object.assign(zoneRead(answer), { rpc: ordinary }), studioId, approvalId: "sender-1" });
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ eventType: "texting_ready", body }));
});

function setup(scope: unknown, error: string | null = null) {
  const rpc = vi.fn(async () => ({ data: scope, error }));
  const switches = vi.fn(() => ({
    data: { send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true }, error: null,
  }));
  const notice = {
    select: () => notice, eq: () => notice, like: () => notice, order: () => notice, limit: () => notice,
    maybeSingle: async () => ({ data: { dedupe_key: "texting_update:sender-1:review:not_sending_yet" }, error: null }),
  };
  const admin = {
    rpc, from: (table: string) => table === "practitioner_notifications"
      ? notice : { select: () => ({ eq: () => ({ maybeSingle: switches }) }) },
  } as never;
  return {
    rpc, switches,
    first: () => notifyTextingReady({ admin, studioId, approvalId: "sender-1:review" }),
    again: () => notifySendingOpened({ admin, studioId, senderId: "sender-1" }),
  };
}

it.each([
  [true, false, false, "booking confirmations"],
  [false, true, false, "24-hour reminders"],
  [false, false, true, "2-hour reminders"],
  [true, true, false, "booking confirmations and 24-hour reminders"],
  [true, false, true, "booking confirmations and 2-hour reminders"],
  [false, true, true, "24-hour reminders and 2-hour reminders"],
  [true, true, true, "booking confirmations, 24-hour reminders and 2-hour reminders"],
] as const)("limits the first and recovered notices to the effective selection %s %s %s", async (confirmations, day, soon, list) => {
  const s = setup({ confirmations, reminder_24h: day, reminder_2h: soon });
  const expected = expect.objectContaining({
    studioId, practitionerId: null, eventType: "texting_ready", dedupeKey: "texting_ready:sender-1:review",
    body: "Your sponsorship covers " + list + ". Only clients who agreed can receive these texts. Check your limits in Text messages.",
  });
  expect(await s.first()).toBe("told");
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expected);
  m.record.mockClear();
  expect(await s.again()).toEqual({ readError: null });
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expected);
  expect(s.rpc).toHaveBeenCalledTimes(2);
  expect(s.rpc).toHaveBeenCalledWith("client_sms_scope", { p_studio_id: studioId });
  expect(s.switches).not.toHaveBeenCalled();
});

it.each([
  ["closed, expired or spent", "closed", null, null],
  ["malformed", { confirmations: true }, null, "scope_read_failed"],
  ["no covered switches", { confirmations: false, reminder_24h: false, reminder_2h: false }, null, "scope_read_failed"],
  ["failed read", "ordinary", "unavailable", "scope_read_failed"],
] as const)("reports approval without promising delivery when scope is %s", async (_, data, error, readError) => {
  const s = setup(data, error);
  expect(await s.first()).toBe("checking");
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    eventType: "texting_update", title: "Your number is approved", body: expect.stringContaining("could not confirm"),
    dedupeKey: "texting_update:sender-1:review:not_sending_yet",
  }));
  m.record.mockClear();
  expect(await s.again()).toEqual({ readError });
  expect(m.record).not.toHaveBeenCalled();
  expect(s.switches).not.toHaveBeenCalled();
});

it("checks again before reporting that a held approval is ready", async () => {
  const s = setup("closed");
  s.rpc.mockResolvedValueOnce({ data: { confirmations: true, reminder_24h: false, reminder_2h: false }, error: null });
  expect(await s.first()).toBe("told");
  m.record.mockClear();
  expect(await s.again()).toEqual({ readError: null });
  expect(s.rpc).toHaveBeenCalledTimes(2);
  expect(m.record).not.toHaveBeenCalled();
});
