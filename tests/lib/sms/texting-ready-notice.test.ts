import { beforeEach, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ record: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: m.record }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.resolve }));
import { OWNER_ONLY_NOTIFICATION_EVENT_TYPES } from "@/lib/notifications/owner-only-events";
import { notifyTextingReady } from "@/lib/sms/texting-ready-notice";

const notify = () => notifyTextingReady({ admin: {} as never, studioId: "studio", approvalId: "sender-1" });
beforeEach(() => {
  m.record.mockReset();
  m.resolve.mockReset().mockResolvedValue({ ok: true });
});

it("tells the owner once, with a link to the texting page", async () => {
  await notify();
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    studioId: "studio", practitionerId: null, eventType: "texting_ready", title: "Texting is ready", href: "/settings/integrations/text-messaging", dedupeKey: "texting_ready:sender-1",
  }));
  expect(OWNER_ONLY_NOTIFICATION_EVENT_TYPES).toContain("texting_ready");
});
it("says nothing while the studio still has no number that may send", async () => {
  m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender" });
  await notify();
  expect(m.record).not.toHaveBeenCalled();
});
it("a failed check does not lose the notice", async () => {
  m.resolve.mockRejectedValue(new Error("down"));
  await notify();
  expect(m.record).toHaveBeenCalledTimes(1);
});
