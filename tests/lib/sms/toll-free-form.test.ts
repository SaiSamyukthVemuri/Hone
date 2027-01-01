import { beforeEach, describe, expect, it, vi } from "vitest";
import { US_STUDIO_ACCOUNT } from "@/tests/fixtures/twilio-accounts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import type { TollfreeVerificationReading } from "@/lib/sms/provider/types";

vi.mock("server-only", () => ({}));
const alerts: Array<{ event: string; severity: string; safeDetails: unknown }> = [];
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: async (a: (typeof alerts)[number]) => void alerts.push(a) }));
vi.mock("@/lib/notifications/practitioner-notifications", () => ({ recordPractitionerNotificationAndWait: async () => undefined }));
const { openTollFreeForm } = await import("@/lib/sms/toll-free-form");
const { closeRequest } = await import("@/lib/sms/campaign-binding-sync");

const STUDIO = "11111111-1111-4111-8111-111111111111";
const PHONE = "+18445550123";
const MG = `MG${"a".repeat(32)}`;
const HH = `HH${"c".repeat(32)}`;
const SOON = new Date(Date.now() + 3 * 86_400_000).toISOString();
const PAST = new Date(Date.now() - 86_400_000).toISOString();
type Recorded = { status: string; missing: string | null; reference: string | null } | null;
type OpenInput = Parameters<typeof openTollFreeForm>[0];

const reading = (over: Partial<TollfreeVerificationReading> = {}): TollfreeVerificationReading => ({
  verificationSid: HH, status: "TWILIO_REJECTED", editAllowed: true, editExpiration: SOON, errorCodes: [30498], numberOwned: true, ...over,
});
const IN_REVIEW = reading({ status: "IN_REVIEW", editAllowed: false, editExpiration: null, errorCodes: [] });

type Plans = { paid?: string | null; held?: string };
function world(recorded: Recorded, twilio: TollfreeVerificationReading | null, plans: Plans = {}) {
  let row = recorded;
  let version = 1;
  const provider = new FakeSmsProvisioningProvider({ tollfreeVerifications: twilio ? { [PHONE]: twilio } : {} });
  const admin = {
    rpc(fn: string, args: Record<string, unknown>) {
      if (fn === "us_texting_entitlement") return Promise.resolve({ data: "legacy", error: null });
      if (fn === "get_live_studio_sms_sender_registration_state") {
        return Promise.resolve({
          data: {
            senders: [{ id: "sender", status: "awaiting_verification", phone_number: PHONE, messaging_service_sid: MG }],
            campaign_bindings: [],
            registrations: row ? [{ sender_id: "sender", phone_number: PHONE, kind: "toll_free_verification", status: row.status, missing_information: row.missing, provider_reference: row.reference, updated_at: `v${version}` }] : [],
          },
          error: null,
        });
      }
      if (fn === "record_studio_sms_sender_registration") {
        if ((row ? `v${version}` : null) !== args.p_expected_updated_at) return Promise.resolve({ data: [{ result: "stale_record" }], error: null });
        row = { status: String(args.p_status), missing: args.p_missing as string | null, reference: args.p_provider_reference as string | null };
        version += 1;
        return Promise.resolve({ data: [{ result: "recorded" }], error: null });
      }
      if (fn === "hone_admin_subscriptions") return Promise.resolve(plans.paid === null ? { data: null, error: { code: "57014" } } : { data: [{ studio_id: STUDIO, status: plans.paid ?? "active", cancel_at: null }], error: null });
      if (fn === "studio_own_number_plan") return Promise.resolve({ data: plans.held ?? "runs", error: null });
      return Promise.resolve({ data: null, error: { code: "XX000" } });
    },
  } as unknown as SupabaseClient;
  const open = (over: Partial<OpenInput> = {}) =>
    openTollFreeForm({
      admin,
      actor: { role: "owner", studioId: STUDIO },
      sender: { status: "awaiting_verification", phone_number: PHONE },
      starter: provider,
      reader: { provider, account: US_STUDIO_ACCOUNT },
      env: { TWILIO_HONE_NOTIFICATION_EMAIL: "verification@example.test" },
      businessType: "",
      approvedCustomerProfileSid: async () => null,
      rateLimit: async () => ({ allowed: true }),
      ...over,
    });
  return { open, provider, admin, row: () => row };
}
const REFUSED = { status: "requires_information", missing: `Carrier codes: 30498. Correct by ${SOON}.`, reference: HH };

beforeEach(() => {
  alerts.length = 0;
  vi.stubEnv("TWILIO_HONE_NOTIFICATION_EMAIL", "verification@example.test");
});

describe("opening Twilio's form", () => {
  it("a refused request opens again on the same number, asks for no business type and buys nothing", async () => {
    const w = world(REFUSED, reading());
    expect(await w.open()).toMatchObject({ ok: true });
    expect(w.provider.inquiries).toEqual([{ phoneNumber: PHONE, notificationEmail: "verification@example.test", businessType: null }]);
    expect(w.provider.calls.purchase).toBe(0);
  });
  it("the first request needs the owner's answer about the business", async () => {
    expect(await world(null, null).open()).toEqual({ ok: false, reason: "invalid_input", changed: false });
    const w = world(null, null);
    expect(await w.open({ businessType: "sole_proprietor" })).toMatchObject({ ok: true });
    expect(w.provider.inquiries[0]!.businessType).toBe("sole_proprietor");
  });
  it("after the seven days the form is still offered", async () => {
    const w = world({ ...REFUSED, status: "rejected", missing: `Carrier codes: 30498. Correct by ${PAST}.` }, reading({ editAllowed: false, editExpiration: PAST }));
    expect(await w.open()).toMatchObject({ ok: true });
  });
});

describe("Twilio's answer is read again first, so no second request is opened", () => {
  it.each<[string, Recorded, TollfreeVerificationReading, string]>([
    ["sent from another window and in review", REFUSED, IN_REVIEW, "in_review"],
    ["no longer open for changes", REFUSED, reading({ editAllowed: false, editExpiration: null, errorCodes: [30524] }), "with_hone"],
    ["refused for something only Hone can correct", { status: "pending", missing: null, reference: HH }, reading({ errorCodes: [30447] }), "with_hone"],
  ])("%s", async (_name, recorded, twilio, reason) => {
    const w = world(recorded, twilio);
    expect(await w.open()).toEqual({ ok: false, reason, changed: true });
    expect(w.provider.calls.tollfreeInquiry).toBe(0);
  });
  it("Twilio cannot be read: nothing is opened and nothing changes", async () => {
    const w = world(REFUSED, reading());
    w.provider.script.tollfreeReadFails = "provider_unavailable";
    expect(await w.open()).toEqual({ ok: false, reason: "unavailable", changed: false });
    expect(w.provider.calls.tollfreeInquiry).toBe(0);
    expect(w.row()).toEqual(REFUSED);
  });
  it("Twilio answers with a status Hone does not know: nothing is opened", async () => {
    const w = world(REFUSED, reading({ status: "SOMETHING_NEW" }));
    expect(await w.open()).toEqual({ ok: false, reason: "unavailable", changed: false });
    expect(w.provider.calls.tollfreeInquiry).toBe(0);
  });
  it.each<[string, Partial<OpenInput>, string]>([
    ["not the owner", { actor: { role: "practitioner", studioId: STUDIO } }, "not_owner"],
    ["too many tries", { rateLimit: async () => ({ allowed: false, retryAfterSeconds: 60 }) }, "rate_limited"],
  ])("%s: Twilio is not asked at all", async (_name, over, reason) => {
    const w = world(REFUSED, reading());
    expect(await w.open(over)).toEqual({ ok: false, reason, changed: false });
    expect(w.provider.calls.tollfreeRead).toBe(0);
    expect(w.provider.calls.tollfreeInquiry).toBe(0);
  });
});

describe("the form needs a plan, asked right before it opens", () => {
  const first = { businessType: "sole_proprietor" };
  it.each<[string, Plans, string]>([
    ["an unpaid invoice", { paid: "past_due" }, "no_paid_plan"],
    ["a canceled plan", { paid: "canceled" }, "no_paid_plan"],
    ["a plan nobody can read", { paid: null }, "plan_unreadable"],
  ])("the first request with %s: Twilio's form stays closed", async (_name, plans, reason) => {
    const w = world(null, null, plans);
    expect(await w.open(first)).toEqual({ ok: false, reason, changed: false });
    expect(w.provider.calls.tollfreeInquiry).toBe(0);
  });
  it("a correction follows the rule of the number's texts, so days of grace count", async () => {
    expect(await world(REFUSED, reading(), { paid: "past_due" }).open()).toMatchObject({ ok: true });
    for (const [held, reason] of [["no_plan", "no_paid_plan"], ["no_number", "plan_unreadable"]] as const) {
      const w = world(REFUSED, reading(), { held });
      expect(await w.open()).toEqual({ ok: false, reason, changed: false });
      expect(w.provider.calls.tollfreeInquiry).toBe(0);
    }
  });
  it("Twilio's answer is still read and shown without a plan", async () => {
    const w = world(REFUSED, IN_REVIEW, { paid: "canceled", held: "no_plan" });
    expect(await w.open()).toEqual({ ok: false, reason: "in_review", changed: true });
  });
});

describe("Twilio refuses to open the request again (HTTP 409)", () => {
  it("the answer is read once more, the request is never tried twice, the button goes away and Hone is told once", async () => {
    const w = world(REFUSED, reading());
    w.provider.script.tollfreeRequestClosed = true;
    expect(await w.open()).toEqual({ ok: false, reason: "with_hone", changed: true });
    expect(w.provider.calls.tollfreeInquiry).toBe(1);
    expect(w.row()).toEqual({ ...REFUSED, missing: `Carrier codes: 30498. Correct by ${SOON}. Closed.` });
    expect(await w.open()).toEqual({ ok: false, reason: "with_hone", changed: true });
    expect(w.provider.calls.tollfreeInquiry).toBe(1);
    expect(alerts).toEqual([expect.objectContaining({ event: "sms_number_needs_hone", severity: "critical", safeDetails: { why: "request_closed", codes: "30498" } })]);
  });
  it("on a first request that Twilio does not show: Hone is told once, however often the owner tries", async () => {
    const w = world(null, null);
    w.provider.script.tollfreeRequestClosed = true;
    const press = () => w.open({ businessType: "sole_proprietor" });
    expect(await press()).toEqual({ ok: false, reason: "with_hone", changed: true });
    expect(w.row()).toEqual({ status: "rejected", missing: "Carrier codes: none given. Closed.", reference: null });
    expect(await press()).toEqual({ ok: false, reason: "with_hone", changed: true });
    expect(w.provider.calls.tollfreeInquiry).toBe(1);
    expect(alerts).toHaveLength(1);
  });
  it.each([
    ["approved", { status: "approved", missing: null, reference: HH }],
    ["in review", { status: "pending", missing: null, reference: HH }],
  ])("an answer recorded in the same moment (%s) is not overwritten, and nobody is alarmed", async (_name, meanwhile) => {
    const w = world(meanwhile, reading());
    expect(await closeRequest({ admin: w.admin, studioId: STUDIO })).toBe("failed");
    expect(w.row()).toEqual(meanwhile);
    expect(alerts).toEqual([]);
  });
  it("because it went into review meanwhile: the owner reads that, and nobody is alarmed", async () => {
    const w = world(REFUSED, reading());
    vi.spyOn(w.provider, "startTollfreeInquiry").mockImplementation(async () => {
      w.provider.script.tollfreeVerifications = { [PHONE]: IN_REVIEW };
      return { ok: false, code: "tollfree_request_closed", retryable: false };
    });
    expect(await w.open()).toEqual({ ok: false, reason: "in_review", changed: true });
    expect(w.row()).toMatchObject({ status: "pending" });
    expect(alerts).toEqual([]);
  });
});
