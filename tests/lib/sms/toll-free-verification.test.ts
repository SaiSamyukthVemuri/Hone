import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import {
  presentSenderStatus,
  senderApproval,
  verificationForSender,
  type StudioSmsSenderState,
} from "@/lib/sms/sender-status";
const alerts: Array<Record<string, unknown>> = [];
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (a: Record<string, unknown>) => {
    alerts.push(a);
    return Promise.resolve();
  },
}));
const { mapTollfreeVerification, syncStudioCampaignBinding, syncCampaignBindings } = await import("@/lib/sms/campaign-binding-sync");
const { sendBookingConfirmationSmsToClient } = await import("@/lib/sms/send-appointment");

const STUDIO = "11111111-1111-4111-8111-111111111111";
const SENDER_ID = "22222222-2222-4222-8222-222222222222";
const TOLL_FREE = "+18445550123";
const MG = `MG${"a".repeat(32)}`;
const HH = `HH${"c".repeat(32)}`;
const T1 = "2026-12-01T00:00:00.123456+00:00";

type Registration = { sender_id: string; phone_number: string; kind: string; status: string; missing_information: string | null; provider_reference: string | null; updated_at: string };
type Sender = { id: string; status: string; phone_number: string | null; messaging_service_sid: string | null };

function db(init: { senders?: Sender[]; registration?: Registration | null; writeFails?: boolean; orderRefused?: boolean; binding?: { checked_at: string } } = {}) {
  const senders: Sender[] = init.senders ?? [{ id: SENDER_ID, status: "active", phone_number: TOLL_FREE, messaging_service_sid: MG }];
  let registration: Registration | null = init.registration ?? null;
  const writes: Array<Record<string, unknown>> = [];
  const campaignWrites: Array<Record<string, unknown>> = [];
  let clock = 0;
  const admin = {
    rpc(fn: string, args: Record<string, unknown> = {}) {
      if (fn === "get_live_studio_sms_sender_registration_state") {
        return Promise.resolve({
          data: {
            senders: senders.map((s) => ({ ...s, studio_id: STUDIO })),
            registrations: registration ? [{ ...registration, studio_id: STUDIO }] : [],
            campaign_bindings: init.binding ? [{ sender_id: SENDER_ID, studio_id: STUDIO, campaign_status: "verified", checked_at: init.binding.checked_at }] : [],
          },
          error: null,
        });
      }
      if (fn === "record_studio_sms_sender_registration") {
        writes.push(args);
        if (init.writeFails) return Promise.resolve({ data: null, error: { code: "08006" } });
        if (init.orderRefused) return Promise.resolve({ data: null, error: { code: "55000", hint: "legacy_stops_unattributed", message: "sms_carry_shared_stops: run attribute_legacy_sms_stops before approving a studio number" } });
        const s = senders.find((x) => x.id === args.p_expected_sender_id && x.status !== "released");
        if (!s || s.phone_number !== args.p_expected_phone) return Promise.resolve({ data: [{ result: "sender_changed" }], error: null });
        if ((registration?.updated_at ?? null) !== args.p_expected_updated_at) return Promise.resolve({ data: [{ result: "stale_record" }], error: null });
        registration = {
          sender_id: s.id,
          phone_number: String(args.p_expected_phone),
          kind: "toll_free_verification",
          status: String(args.p_status),
          missing_information: (args.p_missing as string | null) ?? null,
          provider_reference: (args.p_provider_reference as string | null) ?? null,
          updated_at: `2026-12-0${2 + clock++}T00:00:00.000001+00:00`,
        };
        return Promise.resolve({ data: [{ result: "recorded" }], error: null });
      }
      if (fn === "record_studio_sms_campaign_binding") {
        campaignWrites.push(args);
        return Promise.resolve({ data: [{ result: "recorded" }], error: null });
      }
      if (fn === "resolve_approved_studio_sms_sender") {
        const rows = senders
          .filter((s) => s.status === "active" && registration?.sender_id === s.id && registration.phone_number === s.phone_number && registration.status === "approved")
          .map((s) => ({ messaging_service_sid: s.messaging_service_sid, phone_number: s.phone_number }));
        return Promise.resolve({ data: rows, error: null });
      }
      if (fn === "studio_sms_campaign_sweep_batch") return Promise.resolve({ data: [{ studio_id: STUDIO }], error: null });
      if (fn === "sms_send_permission_facts") {
        return Promise.resolve({ data: { phone: "+12125550188", purposes: ["appointment_confirmations", "appointment_reminders"], unworded_consent: false, keywords: [] }, error: null });
      }
      if (fn === "waitlist_prospect_suppression_candidates") return noOptOuts();
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      if (fn === "sms_legacy_stop_sender") return Promise.resolve({ data: { sender: null }, error: null });
      if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: false, error: null });
      return Promise.resolve({ data: true, error: null });
    },
    from(table: string) {
      if (table === "clients") return noOptOuts();
      throw new Error(`no direct table read (${table})`);
    },
  } as unknown as SupabaseClient;
  return { admin, writes, campaignWrites, registration: () => registration };
}
function noOptOuts() {
  const q = { select: () => q, not: () => q, gt: () => q, order: () => q, limit: () => Promise.resolve({ data: [], error: null }) };
  return q;
}
const reading = (status: string | null, editAllowed = false, errorCodes: number[] = [], numberOwned = true) => ({ verificationSid: HH, status, editAllowed, errorCodes, numberOwned });
let provider: FakeSmsProvisioningProvider;
beforeEach(() => {
  alerts.length = 0;
  provider = new FakeSmsProvisioningProvider({ tollfreeVerifications: { [TOLL_FREE]: reading("PENDING_REVIEW") } });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("toll-free verification status mapped to 0217's vocabulary", () => {
  it.each([
    ["TWILIO_APPROVED", false, [], { status: "approved", missing: null }],
    ["PENDING_REVIEW", false, [], { status: "pending", missing: null }],
    ["IN_REVIEW", false, [], { status: "pending", missing: null }],
    ["TWILIO_REJECTED", true, [30485], { status: "requires_information", missing: "Carrier codes: 30485" }],
    ["TWILIO_REJECTED", true, [], { status: "requires_information", missing: "Carrier codes: none given" }],
    ["TWILIO_REJECTED", false, [30485, 30489], { status: "rejected", missing: "Carrier codes: 30485, 30489" }],
    ["TWILIO_REJECTED", false, [], { status: "rejected", missing: null }],
  ] as const)("%s (edit allowed %s, codes %j)", (status, edit, codes, want) => {
    expect(mapTollfreeVerification(reading(status, edit, [...codes]))).toEqual({ ok: true, reference: HH, ...want });
  });
  it("only TWILIO_APPROVED ever maps to approved", () => {
    for (const s of ["APPROVED", "twilio_approved ", "DRAFT", "VERIFIED", ""]) {
      const m = mapTollfreeVerification(reading(s));
      expect(m.ok && m.status, s).not.toBe("approved");
    }
  });
  it("nothing filed yet, or a draft not yet submitted, is no status at all, so nothing is written", () => {
    expect(mapTollfreeVerification(reading(null))).toEqual({ ok: true, status: null, missing: null, reference: null });
    expect(mapTollfreeVerification(reading("DRAFT"))).toEqual({ ok: true, status: null, missing: null, reference: null });
  });
  it("review P3: an unrecognised status is never guessed: it counts as no status, flagged unknown", () => {
    expect(mapTollfreeVerification(reading("SOMETHING_NEW"))).toEqual({ ok: true, status: null, missing: null, reference: null, unknown: true });
  });
  it("the reason holds carrier codes only, never provider text, and stays inside 0217's 300 characters", () => {
    const m = mapTollfreeVerification(reading("TWILIO_REJECTED", false, Array.from({ length: 200 }, (_, i) => 30400 + i)));
    expect(m.ok && m.missing).toMatch(/^Carrier codes: [0-9, ]+$/);
    expect(m.ok && (m.missing ?? "").length).toBeLessThanOrEqual(300);
  });
});

describe("the sweep checks a toll-free number's verification, not an A2P campaign", () => {
  it("records the verification for the live active sender with the expected sender, number and the record it read", async () => {
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("TWILIO_REJECTED", true, [30485]) };
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "recorded", status: "requires_information" });
    expect(d.writes).toEqual([
      {
        p_studio_id: STUDIO,
        p_expected_sender_id: SENDER_ID,
        p_expected_phone: TOLL_FREE,
        p_status: "requires_information",
        p_missing: "Carrier codes: 30485",
        p_provider_reference: HH,
        p_expected_updated_at: null,
      },
    ]);
    expect(provider.calls.campaignRead).toBe(0);
    expect(d.campaignWrites).toEqual([]);
  });
  it("review P2: a toll-free number with an A2P binding from before 0458 keeps that binding current, so a lapsed campaign stops counting", async () => {
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("TWILIO_REJECTED", true, [30485]) };
    provider.script.campaigns = { [MG]: { campaignSid: `QE${"e".repeat(32)}`, status: "SUSPENDED" } };
    const d = db({ binding: { checked_at: T1 } });
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "recorded", status: "requires_information" });
    expect(d.campaignWrites).toEqual([
      expect.objectContaining({ p_expected_sender_id: SENDER_ID, p_expected_phone: TOLL_FREE, p_campaign_status: "suspended", p_expected_checked_at: T1 }),
    ]);
    expect(d.writes).toHaveLength(1);
  });
  it("review P2: when the old binding cannot be refreshed, the sweep reports the failure and still records the verification", async () => {
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("TWILIO_APPROVED") };
    provider.script.campaigns = { [MG]: { campaignSid: "not-a-campaign", status: "VERIFIED" } };
    const d = db({ binding: { checked_at: T1 } });
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "failed", reason: "provider_read_failed" });
    expect(d.campaignWrites).toEqual([]);
    expect(d.writes).toHaveLength(1);
  });
  it("passes the updated_at it read, so a stale check is refused and nothing is overwritten", async () => {
    const existing: Registration = { sender_id: SENDER_ID, phone_number: TOLL_FREE, kind: "toll_free_verification", status: "pending", missing_information: null, provider_reference: HH, updated_at: T1 };
    const d = db({ registration: existing });
    const original = d.admin.rpc.bind(d.admin);
    (d.admin as unknown as { rpc: typeof original }).rpc = ((fn: string, args?: Record<string, unknown>) => {
      if (fn === "record_studio_sms_sender_registration") existing.updated_at = "2026-12-05T00:00:00+00:00";
      return original(fn, args);
    }) as typeof original;
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "refused", reason: "stale_record" });
    expect(d.writes[0]!.p_expected_updated_at).toBe(T1);
  });
  it("a provider read error writes nothing and raises an ops alert without the number", async () => {
    provider = new FakeSmsProvisioningProvider({ tollfreeReadFails: "provider_unavailable" });
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "failed", reason: "provider_read_failed" });
    expect(d.writes).toEqual([]);
    expect(alerts).toHaveLength(1);
    expect(JSON.stringify(alerts[0])).not.toContain(TOLL_FREE);
  });
  it("review P3: an unrecognised status on a number not approved is skipped with an alert, writes nothing, and the sweep does not fail", async () => {
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("SOMETHING_NEW") };
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "skipped", reason: "unknown_status" });
    expect(d.writes).toEqual([]);
    expect(alerts.map((a) => (a.safeDetails as { stage: string }).stage)).toEqual(["tollfree_unknown_status"]);
    expect(await syncCampaignBindings({ admin: d.admin, provider })).toMatchObject({ checked: 1, skipped: 1, failed: 0 });
  });
  it("review P3: an unrecognised status on an approved number stops it counting (pending, fail closed), without failing the sweep", async () => {
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("SOMETHING_NEW") };
    const d = db({ registration: { sender_id: SENDER_ID, phone_number: TOLL_FREE, kind: "toll_free_verification", status: "approved", missing_information: null, provider_reference: HH, updated_at: T1 } });
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "recorded", status: "pending" });
  });
  it("review P1 (order): an approval the database refuses until pre-stack STOPs are attributed counts as refused, not failed", async () => {
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("TWILIO_APPROVED") };
    const d = db({ orderRefused: true });
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "refused", reason: "legacy_stops_unattributed" });
    expect(await syncCampaignBindings({ admin: d.admin, provider })).toMatchObject({ checked: 1, refused: 1, failed: 0 });
  });
  it("no verification filed yet: skipped, nothing written", async () => {
    provider.script.tollfreeVerifications = {};
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "skipped", reason: "no_verification" });
    expect(d.writes).toEqual([]);
  });
  describe("an approval that no longer has a verification behind it stops counting", () => {
    const approved = (): Registration => ({ sender_id: SENDER_ID, phone_number: TOLL_FREE, kind: "toll_free_verification", status: "approved", missing_information: null, provider_reference: HH, updated_at: T1 });
    it.each([
      ["the verification was deleted", () => ({}), null],
      ["the verification went back to a draft", () => ({ [TOLL_FREE]: reading("DRAFT") }), null],
      ["the number is no longer on Hone's account", () => ({ [TOLL_FREE]: reading(null, false, [], false) }), "tollfree_number_not_owned"],
    ] as const)("%s: writes pending through the compare-and-set writer, and the sender stops resolving", async (_label, script, alertStage) => {
      provider.script.tollfreeVerifications = script() as never;
      const d = db({ registration: approved() });
      const resolveRows = async () => (await d.admin.rpc("resolve_approved_studio_sms_sender", { p_studio_id: STUDIO })).data as unknown[];
      expect(await resolveRows()).toHaveLength(1);
      expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "recorded", status: "pending" });
      expect(d.writes).toEqual([
        {
          p_studio_id: STUDIO,
          p_expected_sender_id: SENDER_ID,
          p_expected_phone: TOLL_FREE,
          p_status: "pending",
          p_missing: null,
          p_provider_reference: null,
          p_expected_updated_at: T1,
        },
      ]);
      expect(d.registration()!.status).toBe("pending");
      expect(await resolveRows()).toEqual([]);
      if (alertStage) {
        expect(alerts).toHaveLength(1);
        expect(alerts[0]).toMatchObject({ event: "sms_campaign_binding_check_failed", studioId: STUDIO, safeDetails: { stage: alertStage } });
        expect(JSON.stringify(alerts[0])).not.toContain(TOLL_FREE);
      } else {
        expect(alerts).toEqual([]);
      }
    });
    it("a number no longer on the account raises the alert even with nothing to revoke, and writes nothing", async () => {
      provider.script.tollfreeVerifications = { [TOLL_FREE]: reading(null, false, [], false) };
      const d = db();
      expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "skipped", reason: "number_not_owned" });
      expect(d.writes).toEqual([]);
      expect(alerts).toHaveLength(1);
    });
    it.each(["provider_timeout", "provider_unavailable", "provider_rate_limited", "provider_network"] as const)(
      "a provider error (%s) leaves an approved row approved, writes nothing, and the sender keeps resolving",
      async (code) => {
        provider = new FakeSmsProvisioningProvider({ tollfreeReadFails: code });
        const d = db({ registration: approved() });
        expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "failed", reason: "provider_read_failed" });
        expect(d.writes).toEqual([]);
        expect(d.registration()!.status).toBe("approved");
        expect((await d.admin.rpc("resolve_approved_studio_sms_sender", { p_studio_id: STUDIO })).data).toHaveLength(1);
      },
    );
    it("a row that was never approved is left as it is when nothing is filed", async () => {
      provider.script.tollfreeVerifications = {};
      const d = db({ registration: { ...approved(), status: "rejected", missing_information: "Carrier codes: 30485" } });
      expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "skipped", reason: "no_verification" });
      expect(d.writes).toEqual([]);
    });
  });
  it("a local number still goes through the campaign check", async () => {
    const d = db({ senders: [{ id: SENDER_ID, status: "active", phone_number: "+12125550123", messaging_service_sid: MG }] });
    await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO });
    expect(provider.calls.campaignRead).toBe(1);
    expect(provider.calls.tollfreeRead).toBe(0);
    expect(d.writes).toEqual([]);
  });
  it("the sweep counts a toll-free check like any other", async () => {
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("TWILIO_APPROVED") };
    const d = db();
    expect(await syncCampaignBindings({ admin: d.admin, provider })).toEqual({ checked: 1, recorded: 1, refused: 0, skipped: 0, failed: 0, read_failed: false, stopped_early: false, deferred: 0 });
  });
});

describe("until its toll-free number is approved, a studio left off a SET allowlist sends no text; with the allowlist unset it keeps the shared sender", () => {
  const ENV = ["VERCEL_ENV", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "HONE_SMS_STUDIO_ALLOWLIST"] as const;
  const saved: Record<string, string | undefined> = {};
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    for (const k of ENV) saved[k] = process.env[k];
    process.env.VERCEL_ENV = "production";
    process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
    process.env.SMS_PHONE_HASH_ACTIVE_KEY = "k1";
    process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
    process.env.TWILIO_AUTH_TOKEN = "token";
    process.env.TWILIO_FROM_NUMBER = "+15550001111";
    delete process.env.HONE_SMS_STUDIO_ALLOWLIST;
    fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"0f".repeat(16)}` }), { status: 201 })));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const send = (admin: SupabaseClient) =>
    sendBookingConfirmationSmsToClient({
      admin,
      appointmentId: "a",
      startsAt: new Date("2026-12-09T15:00:00Z"),
      timezone: "America/New_York",
      studio: { id: STUDIO, name: "Studio", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
      client: { phone: "+12125550188", sms_consent_at: "2026-12-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    } as never);
  it("allowlist unset, in review: the text leaves from the shared sender, never the toll-free number under review", async () => {
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "recorded", status: "pending" });
    expect((await send(d.admin)).ok).toBe(true);
    const body = new URLSearchParams(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.get("From")).toBe("+15550001111");
    expect(body.get("MessagingServiceSid")).toBeNull();
  });
  it("in review: skipped as no_approved_sender with no provider call; approved: the next text leaves from the studio's own number", async () => {
    process.env.HONE_SMS_STUDIO_ALLOWLIST = "33333333-3333-4333-8333-333333333333";
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "recorded", status: "pending" });
    expect(await send(d.admin)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(fetchMock).not.toHaveBeenCalled();
    provider.script.tollfreeVerifications = { [TOLL_FREE]: reading("TWILIO_APPROVED") };
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, studioId: STUDIO })).toEqual({ result: "recorded", status: "approved" });
    expect((await send(d.admin)).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const body = new URLSearchParams(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.get("From")).toBe(TOLL_FREE);
    expect(body.get("MessagingServiceSid")).toBe(MG);
  });
});

describe("the owner's status card for a toll-free number", () => {
  const row = (over: Partial<StudioSmsSenderState> = {}): StudioSmsSenderState => ({
    id: SENDER_ID,
    studio_id: STUDIO,
    provider: "twilio",
    status: "active",
    country: "US",
    requested_area_code: null,
    phone_number: TOLL_FREE,
    provisioned_at: "2026-12-01T00:00:00Z",
    last_test_ok_at: "2026-12-01T00:00:00Z",
    last_error_code: null,
    last_error_at: null,
    released_at: null,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  });
  const active = { ok: true as const, sender: row() };
  const none = { ok: false as const, reason: "no_active_sender" as const };
  const state = (regs: unknown[], senders: unknown[] = [{ id: SENDER_ID, status: "active", phone_number: TOLL_FREE }]) => ({ senders, registrations: regs, campaign_bindings: [] });
  const reg = (over: Record<string, unknown> = {}) => ({ sender_id: SENDER_ID, phone_number: TOLL_FREE, kind: "toll_free_verification", status: "rejected", missing_information: "Carrier codes: 30485", ...over });

  it("reads only THIS live active sender's toll-free verification, for this exact number", () => {
    expect(verificationForSender(state([reg()]), TOLL_FREE)).toEqual({ status: "rejected", reason: "Carrier codes: 30485" });
    const notFiled = { status: "not_filed", reason: null };
    expect(verificationForSender(state([reg({ sender_id: "other" })]), TOLL_FREE)).toEqual(notFiled);
    expect(verificationForSender(state([reg({ phone_number: "+18445550999" })]), TOLL_FREE)).toEqual(notFiled);
    expect(verificationForSender(state([reg({ kind: "us_10dlc" })]), TOLL_FREE)).toEqual(notFiled);
    expect(verificationForSender(state([reg({ status: "bogus" })]), TOLL_FREE)).toBeNull();
    expect(verificationForSender(state([reg()]), "+12125550123")).toBeNull();
    expect(verificationForSender(state([reg()], []), TOLL_FREE)).toBeNull();
    for (const bad of [null, "x", { senders: [] }]) expect(verificationForSender(bad, TOLL_FREE)).toBeNull();
  });
  describe("no verification on file: the card does not say one is waiting", () => {
    it("no row for this sender, or the pending row a revoke leaves (no reference), reads as not filed", () => {
      expect(verificationForSender(state([]), TOLL_FREE)).toEqual({ status: "not_filed", reason: null });
      expect(verificationForSender(state([reg({ status: "pending", missing_information: null, provider_reference: null })]), TOLL_FREE)).toEqual({ status: "not_filed", reason: null });
      expect(verificationForSender(state([reg({ status: "pending", missing_information: null, provider_reference: HH })]), TOLL_FREE)).toEqual({ status: "pending", reason: null });
      expect(senderApproval(none, TOLL_FREE, "not_filed")).toBe("not_filed");
    });
    it.each(["none", "shared"] as const)("texting %s: says nothing is on file, never that texts move once the carrier verifies, and routes to support once", (t) => {
      const v = presentSenderStatus(active, "not_filed", t);
      expect(v.headline).toBe("Verification required");
      expect(v.headline).not.toMatch(/waiting/i);
      expect(v.detail).not.toMatch(/once the carrier verifies|waiting|passed a send test\. Texts to clients move/i);
      expect(v.detail).not.toMatch(/Contact Hone support/i);
      expect(v.recovery).toBe("support");
      expect(v.detail).toMatch(t === "shared" ? /Hone's shared number/ : /sends no texts/i);
    });
  });
  it("approval: pending, needs changes, rejected and suspended come from the recorded verification", () => {
    expect(senderApproval(none, TOLL_FREE, "pending")).toBe("pending");
    expect(senderApproval(none, TOLL_FREE, "requires_information")).toBe("needs_changes");
    expect(senderApproval(none, TOLL_FREE, "rejected")).toBe("rejected");
    expect(senderApproval(none, TOLL_FREE, "suspended")).toBe("suspended");
    expect(senderApproval({ ok: true, source: "studio", messagingServiceSid: MG, senderE164: TOLL_FREE }, TOLL_FREE, "approved")).toBe("approved");
  });
  it("pending with no shared sender: names the verification, says no texts go out and that email reminders still do", () => {
    const v = presentSenderStatus(active, "pending", "none");
    expect(v.headline).toBe("Waiting for approval");
    expect(v.detail).toMatch(/sends no texts/i);
    expect(v.detail).toMatch(/email reminders still go out/i);
  });
  it("pending for an allowlisted studio: texts keep leaving from Hone's shared number", () => {
    const v = presentSenderStatus(active, "pending", "shared");
    expect(v.headline).toBe("Waiting for approval");
    expect(v.detail).toMatch(/Hone's shared number/);
    expect(v.detail).not.toMatch(/sends no texts/i);
  });
  it("needs changes: shows the carrier's codes and routes to support", () => {
    const v = presentSenderStatus(active, "needs_changes", "none", "Carrier codes: 30485");
    expect(v.headline).toBe("Action required");
    expect(v.errorCode).toBe("Carrier codes: 30485");
    expect(v.recovery).toBe("support");
    expect(v.detail).toMatch(/email reminders still go out/i);
  });
  it("needs changes and rejected leave the support line to the card, so it is not said twice", () => {
    for (const a of ["needs_changes", "rejected"] as const) {
      for (const t of ["none", "shared"] as const) expect(presentSenderStatus(active, a, t, "Carrier codes: 30485").detail, `${a} ${t}`).not.toMatch(/Contact Hone support/i);
    }
  });
  it("rejected: shows the reason and routes to support", () => {
    const v = presentSenderStatus(active, "rejected", "none", "Carrier codes: 30485");
    expect(v.headline).toBe("Action required");
    expect(v.errorCode).toBe("Carrier codes: 30485");
    expect(v.recovery).toBe("support");
  });
  it("approved: the number sends", () => {
    const v = presentSenderStatus(active, "approved", "none");
    expect(v.headline).toBe("Verified \u2014 texting active");
    expect(v.errorCode).toBeNull();
  });
  it("a reason is never shown on an approved or pending number", () => {
    for (const a of ["approved", "pending"] as const) expect(presentSenderStatus(active, a, "none", "Carrier codes: 1").errorCode).toBeNull();
  });
  it("a studio with no number of its own and no shared sender is told email reminders still go out", () => {
    const v = presentSenderStatus({ ok: true, sender: null }, "unknown", "none");
    expect(v.detail).toMatch(/sends no texts until it has an approved number/i);
    expect(v.detail).toMatch(/email reminders still go out/i);
  });
});
