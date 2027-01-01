import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPOINTMENT_CHANGE_VERSION, appointmentChangeConsentWording, confirmAppointmentChangeConsent,
  dispatchAppointmentChangeSms, readAppointmentChangeOffer, readAppointmentChangeSettings,
  saveAppointmentChangeSettings, shouldSendRescheduleConfirmation, withdrawAppointmentChangeConsent,
} from "@/lib/sms/appointment-change";
import { changeRoute } from "@/lib/sms/appointment-change-route";
import { recordSmsDeliveryStatus } from "@/lib/sms/delivery-ledger";
import { sendSmsSafely } from "@/lib/sms/twilio";

const mocks = vi.hoisted(() => ({
  sender: vi.fn(), preflight: vi.fn(), clear: vi.fn(), block: vi.fn(), reserve: vi.fn(),
  credentials: vi.fn(), optOut: vi.fn(), fetch: vi.fn(),
}));
vi.mock("@/lib/sms/studio-sender", () => ({
  resolveStudioSmsSender: mocks.sender,
  smsDestinationScope: ({ source }: { source: string }) => new Set(source === "shared" ? ["CA"] : ["CA", "US"]),
}));
vi.mock("@/lib/sms/texting-limits", () => ({ reserveText: mocks.reserve, resolveSenderWithinLimits: mocks.preflight }));
vi.mock("@/lib/sms/account-credentials", () => ({ sendingCredentials: mocks.credentials }));
vi.mock("@/lib/sms/destination-block", () => ({ isSmsDestinationBlocked: mocks.block }));
vi.mock("@/lib/sms/phone-suppression-lookup", () => ({ lookupPhoneWideSuppression: mocks.clear }));
vi.mock("@/lib/sms/consent-ledger-store", () => ({ noteProviderOptOut: mocks.optOut }));

const session = { studioId: randomUUID(), clientId: randomUUID(), sessionId: randomUUID() };
const scope = { ...session, phone: "+14165550152" };
const target = { studioId: scope.studioId, appointmentId: randomUUID() };
const offer = {
  revision: "c".repeat(64), version: APPOINTMENT_CHANGE_VERSION,
  wording: appointmentChangeConsentWording("Fictional studio"), enabled: false,
};
const sender = {
  ok: true, source: "studio", account: { owner: "hone", accountSid: "AC" + "1".repeat(32) },
  senderE164: "+14165550151", messagingServiceSid: "MG" + "3".repeat(32),
} as const;
const sid = "SM" + "b".repeat(32);
const message = {
  account: sender.account, from: sender.senderE164, messagingServiceSid: sender.messagingServiceSid,
  destinations: new Set(["CA"] as const), to: scope.phone, body: "Fictional notification",
};
const purposes = ["appointment_cancellation", "appointment_reschedule"] as const;
const rpc = vi.fn();
const admin = {
  rpc,
  from: () => ({ select: () => ({ eq: () => ({
    maybeSingle: async () => ({ data: { sms_display_name: "Fictional studio", sms_help_contact: "help@example.test" }, error: null }),
  }) }) }),
} as unknown as SupabaseClient;
const ok = (data: unknown) => ({ data, error: null });
let lease: Record<string, unknown>;
let authorize: () => unknown;
const calls = (name: string) => rpc.mock.calls.filter(([fn]) => fn === name).map(([, args]) => args);

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2031-07-14T16:00:00Z"));
  vi.stubGlobal("fetch", mocks.fetch);
  vi.stubEnv("VERCEL_ENV", "test");
  vi.stubEnv("HONE_SMS_NON_PRODUCTION_SENDS", "allow");
  vi.stubEnv("TWILIO_WEBHOOK_BASE_URL", "https://example.invalid");
  vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ fixture: Buffer.alloc(32, 0x37).toString("base64") }));
  vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "fixture");
  mocks.sender.mockResolvedValue(sender);
  mocks.preflight.mockResolvedValue(sender);
  mocks.credentials.mockResolvedValue({ ok: true, accountSid: sender.account.accountSid, authToken: "fictional" });
  mocks.reserve.mockResolvedValue({ state: "open" });
  mocks.clear.mockResolvedValue({ ok: true, suppressed: false });
  mocks.block.mockResolvedValue(false);
  mocks.fetch.mockImplementation(async () => new Response(JSON.stringify({ sid }), { status: 201 }));
  authorize = () => ok(true);
  lease = {
    ...target, state: "leased", eventId: randomUUID(), leaseId: randomUUID(), purpose: purposes[0],
    phone: scope.phone, timezone: "America/Toronto", startsAt: "2031-07-16T18:00:00Z",
    expiresAt: "2031-07-15T16:00:00Z", senderTag: (await changeRoute(admin, scope.studioId, scope.phone))!.tag,
  };
  mocks.sender.mockClear();
  rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "appointment_change_sms_consent") return ok(args.p_action === "offer" ? offer : true);
    if (name === "claim_appointment_change_sms") return ok(lease);
    if (name === "authorize_appointment_change_sms") return authorize();
    if (name === "settle_sms_message") return ok("settled");
    if (name === "finish_appointment_change_sms") return ok(args.p_retry ? "retry" : "closed");
    if (name === "record_sms_delivery_status") return ok([{ result: "updated", purpose: lease.purpose }]);
    throw new Error("Unexpected RPC");
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("independent owner switches and personal portal choice", () => {
  it("uses the studio name only for a confirmed absent identity, never a partial or failed read", async () => {
    const route = async (result: unknown) => {
      const reads: string[] = [];
      const db = { from: (table: string) => ({ select: () => ({ eq: (field: string, value: string) => ({
        maybeSingle: async () => {
          reads.push([table,field,value].join("."));
          return table === "studio_sms_identities" ? result : ok({ name: "Fallback" });
        },
      }) }) }) } as unknown as SupabaseClient;
      const decision = await changeRoute(db,scope.studioId,scope.phone);
      return { name: decision?.name ?? null, reads };
    };
    const first = "studio_sms_identities.studio_id." + scope.studioId;
    expect(await route(ok(null))).toEqual({ name: "Fallback", reads: [first,"studios.id." + scope.studioId] });
    for (const result of [ok({ sms_display_name: "Partial" }), { data: null, error: { code: "08006" } }, {}]) {
      expect(await route(result)).toEqual({ name: null, reads: [first] });
    }
  });

  it("writes only the named switch and treats an incomplete result as unavailable", async () => {
    rpc.mockResolvedValueOnce(ok({ cancellations: true, reschedules: false })).mockResolvedValueOnce(ok({ cancellations: true }));
    expect(await saveAppointmentChangeSettings(admin, scope.studioId, { cancellations: true }))
      .toEqual({ cancellations: true, reschedules: false });
    expect(rpc).toHaveBeenCalledWith("owner_appointment_change_sms", {
      p_studio_id: scope.studioId, p_cancellations: true, p_reschedules: null,
    });
    expect(await readAppointmentChangeSettings(admin, scope.studioId)).toBeNull();
    expect(await saveAppointmentChangeSettings(admin, scope.studioId, {})).toBeNull();
    expect(await saveAppointmentChangeSettings(admin, scope.studioId, { reschedules: "yes" as never })).toBeNull();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("exposes only the exact offer and rechecks the personal decision without sending anything", async () => {
    expect(await readAppointmentChangeOffer(admin, scope)).toEqual(offer);
    expect(await confirmAppointmentChangeConsent(admin, scope, { ...offer, accepted: true })).toBe(true);
    expect(calls("appointment_change_sms_consent").at(-1)).toMatchObject({
      p_action: "agree", p_studio_id: scope.studioId, p_client_id: scope.clientId, p_session_id: scope.sessionId,
      p_phone: scope.phone, p_sender_tag: lease.senderTag, p_revision: offer.revision, p_wording: offer.wording, p_key_ids: ["fixture"],
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([{ accepted: false }, { version: "appointment_sms_consent_v4" }, { revision: "a".repeat(64) }, { wording: "Yes" }])(
    "refuses mismatched or unchecked consent %j", async (patch) => {
      expect(await confirmAppointmentChangeConsent(admin, scope, { ...offer, accepted: true, ...patch })).toBe(false);
      expect(calls("appointment_change_sms_consent").some((arg) => arg.p_action === "agree")).toBe(false);
    },
  );

  it("refuses a STOP or sender change while agreeing, and never needs a sender to withdraw", async () => {
    mocks.clear.mockResolvedValueOnce({ ok: true, suppressed: true });
    expect(await confirmAppointmentChangeConsent(admin, scope, { ...offer, accepted: true })).toBe(false);
    mocks.sender.mockResolvedValueOnce(sender).mockResolvedValue({ ...sender, senderE164: "+14165550153" });
    expect(await confirmAppointmentChangeConsent(admin, scope, { ...offer, accepted: true })).toBe(false);
    expect(calls("appointment_change_sms_consent").some((arg) => arg.p_action === "agree")).toBe(false);
    vi.stubEnv("SMS_PHONE_HASH_KEYS", "");
    mocks.sender.mockRejectedValue(new Error("offline"));
    expect(await readAppointmentChangeOffer(admin, scope)).toBeNull();
    expect(await withdrawAppointmentChangeConsent(admin, session, offer.revision)).toBe(true);
    expect(calls("appointment_change_sms_consent").at(-1)).toEqual({
      p_action: "withdraw", p_revision: offer.revision, p_studio_id: session.studioId, p_client_id: session.clientId, p_session_id: session.sessionId,
    });
  });
});

describe("appointment changes at the provider boundary", () => {
  it.each(purposes)("requires the final guard on %s including thrown and malformed answers", async (purpose) => {
    const input = { ...message, purpose };
    for (const beforeDispatch of [undefined, async () => false, async () => { throw new Error("offline"); }, async () => 1 as never]) {
      expect(await sendSmsSafely({ ...input, beforeDispatch })).toMatchObject({ ok: false, attempt: "none", retryable: false });
    }
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect((await sendSmsSafely(message)).ok).toBe(true);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it.each(purposes)("dispatches one minimal %s with its own status identity and no other contact", async (purpose) => {
    lease.purpose = purpose;
    expect(await dispatchAppointmentChangeSms(admin, target)).toBe("accepted");
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.clear).toHaveBeenCalledTimes(2);
    expect(mocks.clear.mock.invocationCallOrder[1]).toBeGreaterThan(mocks.reserve.mock.invocationCallOrder[0]);
    expect(mocks.fetch.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.clear.mock.invocationCallOrder[1]);
    const body = new URLSearchParams(mocks.fetch.mock.calls[0][1].body);
    expect(body.get("To")).toBe(scope.phone);
    expect(body.get("StatusCallback")).toBe(`https://example.invalid/api/twilio/message-status?m=${lease.leaseId}`);
    expect(body.get("Body")).toBe(purpose === purposes[0]
      ? "Fictional studio: Your appointment for Wednesday, July 16, 2031 at 2:00 PM was cancelled. Reply STOP to opt out or HELP for help."
      : "Fictional studio: Your appointment was rescheduled to Wednesday, July 16, 2031 at 2:00 PM. Reply STOP to opt out or HELP for help.");
    expect(calls("authorize_appointment_change_sms")).toEqual([expect.objectContaining({
      p_event_id: lease.eventId, p_lease_id: lease.leaseId, p_sender: sender.senderE164, p_sender_tag: lease.senderTag,
    })]);
    expect(calls("settle_sms_message")).toEqual([expect.objectContaining({
      p_message_id: lease.leaseId, p_outcome: "accepted", p_provider_message_sid: sid,
    })]);
    expect(await recordSmsDeliveryStatus(admin, { messageId: String(lease.leaseId), providerMessageSid: sid, status: "failed", providerErrorCode: 30034 }))
      .toMatchObject({ purpose, result: "updated" });
  });

  it.each(["account", "sender", "STOP", "unread", "late", "quiet", "lost", "stale"])(
    "makes no provider request on %s after reserving capacity", async (reason) => {
      if (reason === "account") mocks.sender.mockResolvedValue({ ...sender, account: { owner: "hone", accountSid: "AC" + "9".repeat(32) } });
      if (reason === "sender") mocks.sender.mockResolvedValue({ ...sender, senderE164: "+14165550153" });
      if (reason === "STOP" || reason === "unread") {
        mocks.clear.mockResolvedValueOnce({ ok: true, suppressed: false }).mockResolvedValue({ ok: reason === "STOP", suppressed: true });
      }
      if (reason === "late" || reason === "quiet") mocks.reserve.mockImplementationOnce(async () => {
        vi.setSystemTime(new Date(reason === "late" ? "2031-07-15T16:00:00Z" : "2031-07-15T01:00:00Z"));
        return { state: "open" };
      });
      if (reason === "lost") authorize = () => { throw new Error("reply lost"); };
      if (reason === "stale") authorize = () => ok(false);
      expect(await dispatchAppointmentChangeSms(admin, target)).toBe("skipped");
      expect(mocks.reserve).toHaveBeenCalledOnce();
      expect(mocks.fetch).not.toHaveBeenCalled();
    },
  );

  it("refuses unscoped, incomplete, US-on-shared, wrong-tenant and quiet requests", async () => {
    expect(await dispatchAppointmentChangeSms(admin, { ...target, appointmentId: "" })).toBe("unavailable");
    expect(await dispatchAppointmentChangeSms(admin, { ...target, studioId: randomUUID() })).toBe("unavailable");
    rpc.mockResolvedValueOnce(ok({ ...lease, expiresAt: null }));
    expect(await dispatchAppointmentChangeSms(admin, target)).toBe("unavailable");
    mocks.preflight.mockResolvedValueOnce({ ...sender, source: "shared" });
    lease.phone = "+12125550154";
    expect(await dispatchAppointmentChangeSms(admin, target)).toBe("skipped");
    lease.phone = scope.phone;
    vi.setSystemTime(new Date("2031-07-15T11:59:59Z"));
    expect(await dispatchAppointmentChangeSms(admin, target)).toBe("skipped");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.reserve).not.toHaveBeenCalled();
  });

  it("allows only a named absent legacy-route function during rollout and refuses ambiguous reads", async () => {
    const name = "public.appointment_change_sms_legacy_confirmation";
    const message = "Could not find the function " + name + "(p_appointment_id, p_studio_id) in the schema cache";
    for (const [error, allowed] of [
      [{ code: "PGRST202", message }, true],
      [{ code: "42883", message: "function " + name + "(uuid, uuid) does not exist" }, true],
      [{ code: "PGRST202", message, hint: "Perhaps you meant " + name + "(p_appointment_id)" }, false],
      [{ code: "PGRST202", message: "Could not find the function public.some_other()" }, false],
      [{ code: "42883", message: "function public.studio_sms_paused(uuid) does not exist" }, false],
      [{ code: "57014", message }, false],
      [null, false],
    ] as const) {
      rpc.mockResolvedValueOnce({ data: null, error });
      expect(await shouldSendRescheduleConfirmation(admin, target.studioId, target.appointmentId)).toBe(allowed);
    }
    rpc.mockResolvedValueOnce({ data: true, error: { code: "PGRST202", message } });
    expect(await shouldSendRescheduleConfirmation(admin, target.studioId, target.appointmentId)).toBe(false);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("logs a reschedule text skipped by a failed check, in fixed words only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const check = () => shouldSendRescheduleConfirmation(admin, target.studioId, target.appointmentId);
    for (const answer of [true, false]) {
      rpc.mockResolvedValueOnce(ok(answer));
      expect(await check()).toBe(answer);
    }
    expect(log).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: null, error: { code: "57014", message: `canceled for ${scope.phone}` } });
    expect(await check()).toBe(false);
    rpc.mockResolvedValueOnce({ data: null, error: null });
    expect(await check()).toBe(false);
    rpc.mockRejectedValueOnce(new Error(`reset for ${scope.phone}`));
    expect(await check()).toBe(false);
    expect(log.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual(
      Array(3).fill({ event: "sms_reschedule_confirmation_check_failed", timestamp: expect.any(String) }));
    log.mockRestore();
  });

  it("rejects a failed read of the legacy route and never sends after a deferred claim", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    rpc.mockResolvedValueOnce(ok(true)).mockResolvedValueOnce(ok(false)).mockRejectedValueOnce(new Error("unavailable"));
    for (const yes of [true, false, false]) expect(await shouldSendRescheduleConfirmation(admin, target.studioId, target.appointmentId)).toBe(yes);
    log.mockRestore();
    rpc.mockResolvedValueOnce(ok({ state: "deferred" }));
    expect(await dispatchAppointmentChangeSms(admin, null)).toBe("skipped");
    expect(calls("claim_appointment_change_sms")).toEqual([{ p_studio_id: null, p_appointment_id: null }]);
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([["timeout", "unknown", "unknown"], ["503", "unknown", "unknown"], ["429", "refused", "retry"], ["21610", "refused", "refused"]])(
    "settles %s correctly, with no automatic retry after uncertain delivery", async (scenario, outcome, expected) => {
      if (scenario === "timeout") mocks.fetch.mockRejectedValueOnce(new Error("reply lost"));
      else mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify(scenario === "21610" ? { code: 21610 } : {}), {
        status: scenario === "21610" ? 400 : Number(scenario),
      }));
      expect(await dispatchAppointmentChangeSms(admin, target)).toBe(expected);
      expect(mocks.fetch).toHaveBeenCalledOnce();
      expect(calls("settle_sms_message")[0]).toMatchObject({ p_message_id: lease.leaseId, p_outcome: outcome });
      expect(calls("finish_appointment_change_sms")[0].p_retry).toBe(expected === "retry");
      if (scenario === "21610") expect(mocks.optOut).toHaveBeenCalledWith(admin, scope.phone, expect.objectContaining({ providerErrorCode: 21610 }), sender.senderE164);
    },
  );

  it("keeps the dispatch uncertain when the durable result is lost", async () => {
    const original = rpc.getMockImplementation()!;
    rpc.mockImplementation(async (name: string, args: unknown) => name === "settle_sms_message"
      ? { data: null, error: { code: "offline" } } : original(name, args));
    expect(await dispatchAppointmentChangeSms(admin, target)).toBe("unknown");
    expect(calls("finish_appointment_change_sms")).toHaveLength(0);
    expect(mocks.fetch).toHaveBeenCalledOnce();
  });
});
