import { afterEach, beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({ record: vi.fn(async () => undefined) }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: m.record }));
import { simulatedSend, simulateTexts } from "@/lib/sms/kappa-simulation";
import { sendOrPractice } from "@/lib/sms/practice-texts";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";

const BODY = "Maple Room: your visit is booked.";
const send = (to: string) => vi.fn(async () => simulatedSend({ to, from: "+14165550100", body: BODY, account: LEGACY }) ?? { ok: true as const, messageSid: "real" });
beforeEach(() => vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true"));
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("on the test site a booking's text is practiced, and the owner reads the very text in the notifications", async () => {
  expect(await sendOrPractice("studio-1", "+14165550123", send("+14165550123"))).toMatchObject({ ok: true, messageSid: expect.stringMatching(/^SM[0-9a-f]{32}$/) });
  expect(m.record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ studioId: "studio-1", eventType: "texting_update", title: expect.stringContaining("Practice text to"), body: BODY }));
});
it("a phone that ends in 0199 shows a carrier that fails, and no notice claims a text", async () => {
  expect(await sendOrPractice("studio-1", "+14165550199", send("+14165550199"))).toMatchObject({ ok: false, error: "twilio_unreachable" });
  expect(m.record).not.toHaveBeenCalled();
});
it("the simulator's own run is not told twice", async () => {
  const { texts } = await simulateTexts("accepts", () => sendOrPractice("studio-1", "+14165550123", send("+14165550123")));
  expect(texts).toHaveLength(1);
  expect(m.record).not.toHaveBeenCalled();
});
it("everywhere else it is the send itself, with nothing before or after it", async () => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  const real = send("+14165550199");
  expect(await sendOrPractice("studio-1", "+14165550199", real)).toEqual({ ok: true, messageSid: "real" });
  expect(real).toHaveBeenCalledTimes(1);
  expect(m.record).not.toHaveBeenCalled();
});
