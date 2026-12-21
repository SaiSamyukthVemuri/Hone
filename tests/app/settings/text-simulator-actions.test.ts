import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  current: vi.fn(), admin: vi.fn(), review: vi.fn(), confirmation: vi.fn(), day: vi.fn(), hours: vi.fn(),
  facts: vi.fn(), stamp: vi.fn(), inbound: vi.fn(), status: vi.fn(), sender: vi.fn(), ownSender: vi.fn(), rows: {} as Record<string, unknown>, sharers: [] as Array<{ id: string }>, filters: [] as unknown[][],
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/app/api/twilio/inbound-sms/route", () => ({ POST: m.inbound }));
vi.mock("@/app/api/twilio/message-status/route", () => ({ POST: m.status }));
vi.mock("@/lib/sms/kappa-carrier-review", () => ({ recordSimulatedReview: m.review }));
vi.mock("@/lib/sms/consent-ledger-store", () => ({ readSmsPermissionFacts: m.facts }));
vi.mock("@/lib/booking/public-consent-stamp", () => ({ stampPublicBookingConsent: m.stamp }));
vi.mock("@/lib/sms/consent-request-token", () => ({ generateSmsConsentRequestToken: () => "token-1" }));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: m.confirmation, send24hReminderSmsToClient: m.day, send2hReminderSmsToClient: m.hours,
}));
vi.mock("@/lib/sms/sender-status", () => ({ readOwnStudioSmsSender: m.ownSender }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.sender }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.current }));
const table = (name: string) => {
  if (name === "sms_outbound_messages") throw new Error("permission denied for table sms_outbound_messages");
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => { m.filters.push([name, column, value]); return chain; },
    maybeSingle: async () => ({ data: m.rows[name] ?? null, error: null }),
    limit: async () => ({ data: m.sharers, error: null }),
  };
  return chain;
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: table }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { m.admin(); return { from: table }; } }));

import * as simulator from "@/app/(app)/settings/integrations/text-messaging/simulator-actions";
import { simulatedSend, textSimulationActive } from "@/lib/sms/kappa-simulation";
import { sealDeliveryReceipt } from "@/lib/sms/kappa-delivery-receipt";

const STUDIO = { id: "studio-1", timezone: "America/New_York" };
const SENDER = "+18445550142";
const SID = "SM" + "2".repeat(32);
const LEDGER = "11111111-2222-4333-8444-555555555555";
const receipt = (studioId = STUDIO.id) => sealDeliveryReceipt(studioId, { ledgerId: LEDGER, messageSid: SID }) ?? "";
const everyAction: Array<[string, () => Promise<{ ok: boolean }>]> = [
  ["review", () => simulator.answerSimulatedReviewAction("number", "Approved")],
  ["consent", () => simulator.openSimulatedConsentAction("visit-1")],
  ["send", () => simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" })],
  ["delivery", () => simulator.simulateDeliveryAction(receipt(), "delivered")],
  ["reply", () => simulator.simulateReplyAction("visit-1", "STOP")],
];

beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "test-signing-secret");
  m.current.mockResolvedValue({ practitioner: { role: "owner", user_id: "user-1" }, studio: STUDIO });
  m.ownSender.mockResolvedValue({ ok: true, sender: { phone_number: SENDER } });
  m.sender.mockResolvedValue({ ok: true, source: "studio", senderE164: SENDER });
  m.facts.mockResolvedValue({ ok: true, facts: { purposes: [] } });
  m.inbound.mockResolvedValue(new Response("<Response><Message>You&amp;me</Message></Response>"));
  m.status.mockResolvedValue(new Response(null, { status: 204 }));
  m.rows = {
    appointments: { id: "visit-1", client_id: "client-1", starts_at: "2027-01-05T15:00:00.000Z" },
    clients: { id: "client-1", phone: "(212) 555-0123", sms_consent_at: null, sms_opted_out_at: null, sms_opt_out_source: null },
  };
  m.filters = [];
  m.sharers = [{ id: "client-1" }];
});
afterEach(() => { vi.unstubAllEnvs(); vi.clearAllMocks(); });

describe("who can use the simulator", () => {
  it.each(everyAction)("%s refuses a practitioner before any service-role client exists", async (_name, act) => {
    m.current.mockResolvedValue({ practitioner: { role: "practitioner", user_id: "user-2" }, studio: STUDIO });
    expect((await act()).ok).toBe(false);
    expect(m.admin).not.toHaveBeenCalled();
  });
  it.each(everyAction)("%s refuses the owner anywhere but synthetic Kappa", async (_name, act) => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect((await act()).ok).toBe(false);
    expect(m.admin).not.toHaveBeenCalled();
    for (const call of [m.review, m.confirmation, m.inbound, m.status]) expect(call).not.toHaveBeenCalled();
  });
  it("every read is scoped to the owner's studio", async () => {
    m.confirmation.mockResolvedValue({ ok: true, messageSid: SID });
    for (const [, act] of everyAction) await act();
    for (const name of ["appointments", "clients"]) expect(m.filters).toContainEqual([name, "studio_id", "studio-1"]);
  });
});

describe("what each step does", () => {
  it("sends through the real sender inside the simulation, with the client's current consent", async () => {
    const inside: boolean[] = [];
    m.day.mockImplementation(async () => { inside.push(textSimulationActive()); return { ok: true, messageSid: SID }; });
    const out = await simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "reminder_24h", carrier: "accepts" });
    expect(out.ok).toBe(true);
    expect(inside).toEqual([true]);
    expect(m.day).toHaveBeenCalledWith(expect.objectContaining({
      client: m.rows.clients, window: { startIso: "2027-01-05T14:59:00.000Z", endIso: "2027-01-05T15:01:00.000Z" },
    }));
    expect(textSimulationActive()).toBe(false);
  });
  it("a first agreement counts once the client has recorded it, and never before", async () => {
    m.confirmation.mockResolvedValue({ ok: true, messageSid: SID });
    const send = () => simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" });
    await send();
    expect(m.stamp).not.toHaveBeenCalled();
    expect(m.confirmation.mock.calls[0][0].client.sms_consent_at).toBeNull();
    m.facts.mockResolvedValue({ ok: true, facts: { purposes: ["appointment_confirmations"] } });
    m.stamp.mockResolvedValue({ result: "stamped", smsConsentAt: "2027-01-01T00:00:00.000Z", smsOptedOutAt: null });
    await send();
    expect(m.stamp).toHaveBeenCalledWith(expect.anything(), "client-1", expect.any(String));
    expect(m.confirmation.mock.calls[1][0].client.sms_consent_at).toBe("2027-01-01T00:00:00.000Z");
  });
  it("an agreement for a number two clients share stamps neither of them", async () => {
    m.sharers = [{ id: "client-1" }, { id: "client-2" }];
    m.facts.mockResolvedValue({ ok: true, facts: { purposes: ["appointment_confirmations"] } });
    m.confirmation.mockResolvedValue({ ok: false, skipped: true, reason: "client_no_consent" });
    await simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" });
    expect(m.stamp).not.toHaveBeenCalled();
  });
  it("a client who opted out is never stamped as agreeing", async () => {
    m.rows.clients = { ...(m.rows.clients as object), sms_opted_out_at: "2027-01-01T00:00:00.000Z" };
    m.facts.mockResolvedValue({ ok: true, facts: { purposes: ["appointment_confirmations"] } });
    m.confirmation.mockResolvedValue({ ok: false, skipped: true, reason: "client_opted_out" });
    await simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" });
    expect(m.stamp).not.toHaveBeenCalled();
  });
  it("says plainly why a text was not sent", async () => {
    m.confirmation.mockResolvedValue({ ok: false, skipped: true, reason: "client_no_consent" });
    expect(await simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" }))
      .toEqual({ ok: false, message: "Not sent. This client has not agreed to texts." });
  });
  it.each([["twilio_unreachable", "carrier could not be reached"], ["sms_send_exception", "problem in Hone"]])("%s is not mistaken for another failure", async (error, words) => {
    m.confirmation.mockResolvedValue({ ok: false, error, retryable: true });
    const out = await simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "unreachable" });
    expect(out.ok).toBe(false);
    expect(out.message).toContain(words);
  });
  it("opens the client's own agreement page and records nothing itself", async () => {
    expect(await simulator.openSimulatedConsentAction("visit-1")).toMatchObject({ ok: true, consentPath: "/text-consent/token-1" });
  });
  it("a reply arrives as a signed webhook from the client to the studio's number", async () => {
    expect(await simulator.simulateReplyAction("visit-1", "STOP")).toMatchObject({ ok: true, body: "You&me" });
    const request = m.inbound.mock.calls[0][0] as Request;
    expect(request.headers.get("x-twilio-signature")).toBeTruthy();
    expect(Object.fromEntries(new URLSearchParams(await request.text()))).toMatchObject({ From: "+12125550123", To: SENDER, Body: "STOP" });
  });
  it.each([["delivered", "delivered", undefined], ["undelivered", "undelivered", "30003"], ["carrier_blocked", "undelivered", "30034"]] as const)(
    "%s arrives as a signed delivery report for that text", async (choice, status, code) => {
      expect((await simulator.simulateDeliveryAction(receipt(), choice)).ok).toBe(true);
      const request = m.status.mock.calls[0][0] as Request;
      expect(new URL(request.url).search).toBe(`?m=${LEDGER}`);
      const form = Object.fromEntries(new URLSearchParams(await request.text()));
      expect([form.MessageSid, form.MessageStatus, form.ErrorCode]).toEqual([SID, status, code]);
    });
  it("a sent text hands back a receipt that its own delivery report accepts", async () => {
    m.confirmation.mockImplementation(async () => simulatedSend({
      to: "+12125550123", from: SENDER, body: "See you", statusCallbackUrl: `https://hone.example/api/twilio/message-status?m=${LEDGER}`,
    }));
    const sent = await simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" });
    expect((await simulator.simulateDeliveryAction(sent.receipt!, "delivered")).ok).toBe(true);
    expect(new URL((m.status.mock.calls[0][0] as Request).url).searchParams.get("m")).toBe(LEDGER);
  });
  it.each([
    ["another studio's receipt", () => receipt("studio-2")],
    ["another studio's receipt relabelled", () => receipt("studio-2").replace("studio-2", STUDIO.id)],
    ["a bare message id", () => SID],
  ])("%s records nothing", async (_name, forged) => {
    expect((await simulator.simulateDeliveryAction(forged(), "delivered")).ok).toBe(false);
    expect(m.status).not.toHaveBeenCalled();
  });
  it("a webhook refusal is shown as a failure", async () => {
    m.inbound.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await simulator.simulateReplyAction("visit-1", "START")).ok).toBe(false);
  });
});
