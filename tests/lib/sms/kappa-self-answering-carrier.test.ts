import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const h = vi.hoisted(() => ({ kappa: true, readings: [] as unknown[], profile: null as unknown, refreshed: 0 }));
vi.mock("@/lib/sms/kappa-simulation", () => ({ onSyntheticKappa: () => h.kappa, isSyntheticSender: (p: string | null) => p === PHONE }));
vi.mock("@/lib/sms/sender-account", () => ({ senderAccountFor: async () => ({ ok: true, account: { owner: "hone" } }) }));
vi.mock("@/lib/sms/customer-profile", () => ({ createCustomerProfileStore: () => ({ read: async () => h.profile }), refreshCustomerProfile: async () => ((h.refreshed += 1), { ok: true }) }));
vi.mock("@/lib/sms/campaign-binding-sync", () => ({
  syncStudioCampaignBinding: async ({ provider }: { provider: { readTollfreeVerification: (q: unknown) => Promise<{ verification: { status: string; verificationSid: string } }> } }) => {
    h.readings.push((await provider.readTollfreeVerification({ phoneNumber: PHONE })).verification);
    return { result: "recorded" };
  },
}));
import { answerWaitingReviews, recordSimulatedReview, type SimulatedSubmission } from "@/lib/sms/kappa-carrier-review";

const PHONE = "+18335550123";
const NOW = new Date("2026-12-25T12:00:00Z");
const ago = (seconds: number) => new Date(NOW.getTime() - seconds * 1000).toISOString();
let registrations: unknown[];
const admin = { rpc: async () => ({ data: { registrations }, error: null }) } as never;
const answer = (senderPhone: string | null = PHONE) => answerWaitingReviews({ admin, studioId: "s", senderPhone, now: NOW });
const submitted = async (submission: SimulatedSubmission) => {
  await recordSimulatedReview({ admin, studioId: "s", senderPhone: PHONE, form: "number", review: "Pending", submission });
  return (h.readings.pop() as { verificationSid: string }).verificationSid;
};
const waiting = (reference: string | null, seconds: number, status = "pending") => ({ phone_number: PHONE, kind: "toll_free_verification", status, provider_reference: reference, updated_at: ago(seconds) });
beforeEach(() => { Object.assign(h, { kappa: true, readings: [], profile: null, refreshed: 0 }); registrations = []; });

describe("the made-up carrier of the test site answers by itself", () => {
  it.each([["complete", "TWILIO_APPROVED"], ["missing_detail", "TWILIO_REJECTED"]] as const)("a %s request gets %s after a minute and not before", async (submission, status) => {
    const reference = await submitted(submission);
    registrations = [waiting(reference, 59)];
    expect(await answer()).toBe(false);
    registrations = [waiting(reference, 60)];
    expect(await answer()).toBe(true);
    expect(h.readings).toEqual([expect.objectContaining({ status, verificationSid: reference })]);
  });
  it.each<[string, () => unknown[]]>([
    ["a number whose request was never sent", () => [waiting(null, 600)]],
    ["an answered request", () => [waiting("HHx", 600, "approved")]],
    ["nothing at all", () => []],
  ])("answers nothing for %s", async (_name, rows) => {
    registrations = rows();
    expect(await answer()).toBe(false);
    expect(h.readings).toEqual([]);
  });
  it("approves waiting business details first", async () => {
    h.profile = { status: "pending_review", updatedAt: ago(61), customerProfileSid: "BU1" };
    expect(await answer()).toBe(true);
    expect(h.refreshed).toBe(1);
  });
  it("does nothing outside the test site or for a real number", async () => {
    registrations = [waiting("HHx", 600)];
    expect(await answer("+18335559999")).toBe(false);
    h.kappa = false;
    expect(await answer()).toBe(false);
    expect(h.readings).toEqual([]);
  });
});
