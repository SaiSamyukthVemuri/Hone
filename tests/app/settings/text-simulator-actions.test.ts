import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  current: vi.fn(), admin: vi.fn(), review: vi.fn(), confirmation: vi.fn(), day: vi.fn(), hours: vi.fn(),
  inbound: vi.fn(), status: vi.fn(), sender: vi.fn(), ownSender: vi.fn(), rows: {} as Record<string, unknown>, filters: [] as unknown[][],
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/app/api/twilio/inbound-sms/route", () => ({ POST: m.inbound }));
vi.mock("@/app/api/twilio/message-status/route", () => ({ POST: m.status }));
vi.mock("@/lib/sms/kappa-carrier-review", () => ({ recordSimulatedReview: m.review }));
vi.mock("@/lib/sms/consent-request-token", () => ({ generateSmsConsentRequestToken: () => "token-1" }));
vi.mock("@/lib/sms/send-appointment", () => ({
  sendBookingConfirmationSmsToClient: m.confirmation, send24hReminderSmsToClient: m.day, send2hReminderSmsToClient: m.hours,
}));
vi.mock("@/lib/sms/sender-status", () => ({ readOwnStudioSmsSender: m.ownSender }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.sender }));
vi.mock("@/lib/supabase/queries", () => ({ getCurrentPractitionerWithStudio: m.current }));
const table = (name: string) => {
  const chain = {
    select: () => chain,
    eq: (column: string, value: unknown) => { m.filters.push([name, column, value]); return chain; },
    maybeSingle: async () => ({ data: m.rows[name] ?? null, error: null }),
  };
  return chain;
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: table }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { m.admin(); return { from: table }; } }));

import * as simulator from "@/app/(app)/settings/integrations/text-messaging/simulator-actions";
import { textSimulationActive } from "@/lib/sms/kappa-simulation";

const STUDIO = { id: "studio-1", timezone: "America/New_York" };
const SENDER = "+18445550142";
const SID = "SM" + "2".repeat(32);
const everyAction: Array<[string, () => Promise<{ ok: boolean }>]> = [
  ["review", () => simulator.answerSimulatedReviewAction("number", "Approved")],
  ["consent", () => simulator.openSimulatedConsentAction("visit-1")],
  ["send", () => simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" })],
  ["delivery", () => simulator.simulateDeliveryAction(SID, "delivered")],
  ["reply", () => simulator.simulateReplyAction("visit-1", "STOP")],
];

beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  m.current.mockResolvedValue({ practitioner: { role: "owner", user_id: "user-1" }, studio: STUDIO });
  m.ownSender.mockResolvedValue({ ok: true, sender: { phone_number: SENDER } });
  m.sender.mockResolvedValue({ ok: true, source: "studio", senderE164: SENDER });
  m.inbound.mockResolvedValue(new Response("<Response><Message>You&amp;me</Message></Response>"));
  m.status.mockResolvedValue(new Response(null, { status: 204 }));
  m.rows = {
    appointments: { id: "visit-1", client_id: "client-1", starts_at: "2027-01-05T15:00:00.000Z" },
    clients: { id: "client-1", phone: "(212) 555-0123", sms_consent_at: null, sms_opted_out_at: null, sms_opt_out_source: null },
    sms_outbound_messages: { id: "row-1" },
  };
  m.filters = [];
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
    for (const name of ["appointments", "clients", "sms_outbound_messages"]) expect(m.filters).toContainEqual([name, "studio_id", "studio-1"]);
  });
});

describe("what each step does", () => {
  it("sends through the real sender inside the simulation, with the client's current consent", async () => {
    m.day.mockImplementation(async () => ({ ok: true, messageSid: textSimulationActive() ? SID : "outside" }));
    const out = await simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "reminder_24h", carrier: "accepts" });
    expect(out).toMatchObject({ ok: true, messageSid: SID });
    expect(m.day).toHaveBeenCalledWith(expect.objectContaining({
      client: m.rows.clients, window: { startIso: "2027-01-05T14:59:00.000Z", endIso: "2027-01-05T15:01:00.000Z" },
    }));
    expect(textSimulationActive()).toBe(false);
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
      expect((await simulator.simulateDeliveryAction(SID, choice)).ok).toBe(true);
      const request = m.status.mock.calls[0][0] as Request;
      expect(new URL(request.url).search).toBe("?m=row-1");
      const form = Object.fromEntries(new URLSearchParams(await request.text()));
      expect([form.MessageSid, form.MessageStatus, form.ErrorCode]).toEqual([SID, status, code]);
    });
  it("a webhook refusal is shown as a failure", async () => {
    m.inbound.mockResolvedValue(new Response(null, { status: 403 }));
    expect((await simulator.simulateReplyAction("visit-1", "START")).ok).toBe(false);
  });
});
