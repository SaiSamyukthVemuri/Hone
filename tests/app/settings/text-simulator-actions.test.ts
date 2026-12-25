import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY, US_STUDIO_ACCOUNT, US_SUB_SID } from "@/tests/fixtures/twilio-accounts";

const m = vi.hoisted(() => ({
  current: vi.fn(), admin: vi.fn(), review: vi.fn(), waiting: vi.fn(), confirmation: vi.fn(), day: vi.fn(), hours: vi.fn(),
  facts: vi.fn(), stamp: vi.fn(), inbound: vi.fn(), status: vi.fn(), sender: vi.fn(), ownSender: vi.fn(), invite: vi.fn(), choices: vi.fn(), blocked: vi.fn(), settings: vi.fn(), inHours: vi.fn(), request: vi.fn(), decide: vi.fn(), ready: vi.fn(), changes: vi.fn(),
  note: vi.fn(), recover: vi.fn(),
  lists: {} as Record<string, unknown[]>, rows: {} as Record<string, unknown>, sharers: [] as Array<{ id: string }>, filters: [] as unknown[][],
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/app/api/twilio/inbound-sms/route", () => ({ POST: m.inbound }));
vi.mock("@/app/api/twilio/message-status/route", () => ({ POST: m.status }));
vi.mock("@/app/(app)/settings/waitlist/invite-actions", () => ({ inviteToBookAction: m.invite }));
vi.mock("@/lib/portal/reminder-preferences", () => ({ loadReminderChoices: m.choices }));
vi.mock("@/lib/sms/destination-block", () => ({ isSmsDestinationBlocked: m.blocked }));
vi.mock("@/lib/studio/settings", () => ({ readStudioSettings: m.settings }));
vi.mock("@/lib/sms/reminder-quiet-hours", () => ({ withinSmsSendingHours: m.inHours }));
vi.mock("@/lib/sms/shared-number-setup", () => ({ readSharedNumberRequest: m.request, decideSharedNumberRequest: m.decide }));
vi.mock("@/lib/sms/texting-ready-notice", () => ({ notifyTextingReady: m.ready, notifyTextingNeedsChanges: m.changes }));
vi.mock("@/lib/sms/inbound-recovery", () => ({ noteUncheckedInbound: m.note, recoverInboundTexts: m.recover }));
vi.mock("@/lib/sms/kappa-carrier-review", () => ({ recordSimulatedReview: m.review, answerWaitingReviews: m.waiting }));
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
    neq: (column: string, value: unknown) => { m.filters.push([name, `not ${column}`, value]); return chain; },
    order: () => chain,
    maybeSingle: async () => ({ data: m.rows[name] ?? null, error: null }),
    limit: async () => ({ data: m.lists[name] ?? m.sharers, error: null }),
    then: (done: (r: unknown) => unknown) => Promise.resolve({ data: m.lists[name] ?? [], error: null }).then(done),
  };
  return chain;
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from: table }) }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => { m.admin(); return { from: table }; } }));

import * as simulator from "@/app/(app)/settings/integrations/text-messaging/simulator-actions";
import { simulatedMissedTexts, simulatedSend, textSimulationActive } from "@/lib/sms/kappa-simulation";
import { sealDeliveryReceipt } from "@/lib/sms/kappa-delivery-receipt";

const STUDIO = { id: "studio-1", timezone: "America/New_York" };
const SENDER = "+18445550142";
const SID = "SM" + "2".repeat(32);
const LEDGER = "11111111-2222-4333-8444-555555555555";
const receipt = (studioId = STUDIO.id) => sealDeliveryReceipt(studioId, { ledgerId: LEDGER, messageSid: SID, account: US_STUDIO_ACCOUNT }) ?? "";
const everyAction: Array<[string, () => Promise<{ ok: boolean }>]> = [
  ["review", () => simulator.submitSimulatedReviewAction("number", "complete")],
  ["consent", () => simulator.openSimulatedConsentAction("visit-1")],
  ["send", () => simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "confirmation", carrier: "accepts" })],
  ["delivery", () => simulator.simulateDeliveryAction(receipt(), "delivered")],
  ["reply", () => simulator.simulateReplyAction("visit-1", "STOP")],
  ["missed reply", () => simulator.simulateMissedReplyAction("visit-1", "STOP")],
  ["stop reach", () => simulator.checkStopReachAction("visit-1")],
  ["waitlist", () => simulator.inviteNextWaitlistPersonAction()],
  ["shared-number review", () => simulator.answerSharedNumberReviewAction("approved")],
];

beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "test-signing-secret");
  m.current.mockResolvedValue({ practitioner: { role: "owner", user_id: "user-1" }, studio: STUDIO });
  m.ownSender.mockResolvedValue({ ok: true, sender: { phone_number: SENDER } });
  m.sender.mockResolvedValue({ ok: true, source: "studio", account: US_STUDIO_ACCOUNT, senderE164: SENDER });
  m.facts.mockResolvedValue({ ok: true, facts: { purposes: [], keywords: [] } });
  m.choices.mockResolvedValue({ email_24h: true, email_2h: true, sms_24h: true, sms_2h: true, email_rebooking: true });
  m.blocked.mockResolvedValue(false);
  m.settings.mockResolvedValue({ send_waitlist_invitation_sms: true });
  m.inHours.mockReturnValue(true);
  m.request.mockResolvedValue({ state: { kind: "awaiting_approval", requestedAt: "2027-01-01T00:00:00.000Z" }, requestId: "request-1" });
  m.decide.mockResolvedValue("approved");
  m.invite.mockResolvedValue({ outcome: { state: "refused", code: "already_invited" } });
  m.lists = {
    new_client_waitlist_entries: [{ id: "entry-1", name: "Sam", phone: "(416) 555-0123", sms_consent_at: "2027-01-01T00:00:00.000Z", sms_opted_out_at: null }],
    services: [{ id: "service-0", name: "Brows", modality: "electrolysis", active: true }, { id: "service-1", name: "Consultation", modality: "consultation", active: true }],
    studio_payment_jurisdictions: [{ studio_id: "studio-2" }],
  };
  m.inbound.mockResolvedValue(new Response("<Response><Message>You&amp;me</Message></Response>"));
  m.status.mockResolvedValue(new Response(null, { status: 204 }));
  m.recover.mockResolvedValue({ ok: true, accounts: 1, recovered: 1, startsLeft: 0, incomplete: 0 });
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
    for (const call of [m.review, m.confirmation, m.inbound, m.status, m.invite, m.decide, m.request]) expect(call).not.toHaveBeenCalled();
  });
  it("every read is scoped to the owner's studio", async () => {
    m.confirmation.mockResolvedValue({ ok: true, messageSid: SID });
    for (const [, act] of everyAction) await act();
    for (const name of ["appointments", "clients", "new_client_waitlist_entries", "services"]) expect(m.filters).toContainEqual([name, "studio_id", "studio-1"]);
  });
});

describe("a text Hone missed", () => {
  it("marks this studio's own account, then recovers against a made-up list that exists only for that run", async () => {
    const lists: unknown[] = [];
    m.recover.mockImplementation(async () => {
      lists.push(simulatedMissedTexts(SENDER), simulatedMissedTexts("+18445550999"));
      return { ok: true, accounts: 1, recovered: 1, startsLeft: 0, incomplete: 0 };
    });
    expect(await simulator.simulateMissedReplyAction("visit-1", "STOP")).toMatchObject({ ok: true, message: expect.stringContaining("the missed STOP is recorded") });
    expect(m.note).toHaveBeenCalledWith(US_SUB_SID);
    expect(lists).toEqual([[expect.objectContaining({ from: "+12125550123", to: SENDER, body: "STOP" })], []]);
    expect(simulatedMissedTexts(SENDER)).toBeNull();
  });
  it("a missed START is shown as found and not applied", async () => {
    m.recover.mockResolvedValue({ ok: true, accounts: 1, recovered: 0, startsLeft: 1, incomplete: 0 });
    expect(await simulator.simulateMissedReplyAction("visit-1", "START")).toMatchObject({ ok: true, message: expect.stringContaining("not applied") });
  });
  it("a studio on the older account has no such recovery", async () => {
    m.sender.mockResolvedValue({ ok: true, source: "shared", account: LEGACY, senderE164: SENDER });
    expect((await simulator.simulateMissedReplyAction("visit-1", "STOP")).ok).toBe(false);
    expect([m.note, m.recover].map((f) => f.mock.calls.length)).toEqual([0, 0]);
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
      .toEqual({ ok: false, message: "Not sent. This client has not agreed to texts.", note: "Email: none. Your message settings do not send this one by email." });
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
      to: "+12125550123", from: SENDER, account: US_STUDIO_ACCOUNT, body: "See you", statusCallbackUrl: `https://hone.example/api/twilio/message-status?m=${LEDGER}`,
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

describe("the shared number, STOP and the waitlist", () => {
  const SHARED = "+14165550100";
  const stopOn = (sender: string) => ({ ok: true, facts: { purposes: [], keywords: [{ sender, lastStopAt: "2027-01-01T00:00:00.000Z", lastStartAt: null }] } });
  const reach = () => simulator.checkStopReachAction("visit-1");

  it("a reply reaches the shared number too, and never a real one", async () => {
    m.sender.mockResolvedValue({ ok: true, source: "shared", account: LEGACY, senderE164: SHARED });
    expect((await simulator.simulateReplyAction("visit-1", "STOP")).ok).toBe(true);
    expect(await (m.inbound.mock.calls[0][0] as Request).text()).toContain("To=%2B14165550100");
    m.inbound.mockClear();
    m.sender.mockResolvedValue({ ok: true, source: "shared", account: LEGACY, senderE164: "+16045310100" });
    expect((await simulator.simulateReplyAction("visit-1", "STOP")).ok).toBe(false);
    expect(m.inbound).not.toHaveBeenCalled();
  });
  it("a STOP on the shared number stops the phone at another studio on it", async () => {
    m.sender.mockResolvedValue({ ok: true, source: "shared", account: LEGACY, senderE164: SHARED });
    m.facts.mockResolvedValue(stopOn(SHARED));
    expect(await reach()).toEqual({ ok: true, message: "Checked: another studio on Hone's shared number cannot text this phone either." });
    expect(m.facts.mock.calls.map((c) => c[1])).toEqual(["studio-1", "studio-2"]);
    expect(m.filters).toContainEqual(["studio_payment_jurisdictions", "not studio_id", "studio-1"]);
  });
  it("a STOP on the studio's own number stays with it", async () => {
    m.sender.mockImplementation(async (_db: unknown, id: string) => id === "studio-1" ? { ok: true, source: "studio", account: US_STUDIO_ACCOUNT, senderE164: SENDER } : { ok: true, source: "shared", account: LEGACY, senderE164: SHARED });
    m.facts.mockResolvedValue(stopOn(SENDER));
    expect((await reach()).message).toContain("stays with your number");
  });
  it("asks for a STOP first, and says when there is no studio to compare", async () => {
    m.sender.mockResolvedValue({ ok: true, source: "shared", account: LEGACY, senderE164: SHARED });
    expect((await reach()).message).toContain("Choose Reply STOP first");
    m.facts.mockResolvedValue(stopOn(SHARED));
    m.lists.studio_payment_jurisdictions = [];
    expect(await reach()).toMatchObject({ ok: false, message: expect.stringContaining("nothing to compare") });
  });
  it("invites the next waiting person through the real invitation, and shows the text Hone sends just after it", async () => {
    m.invite.mockImplementation(async (form: FormData) => {
      expect(Object.fromEntries(form)).toMatchObject({ entry_id: "entry-1", service_id: "service-1", allowed_days_preset: "every", window_days: "14" });
      setTimeout(() => simulatedSend({ to: "+14165550123", from: SHARED, account: LEGACY, body: "Book here", statusCallbackUrl: `https://hone.test/api?m=${LEDGER}` }), 20);
      return { outcome: { state: "committed", expiresAt: null, delivery: "accepted" } };
    });
    expect(await simulator.inviteNextWaitlistPersonAction()).toMatchObject({ ok: true, body: "Book here", receipt: expect.any(String), note: expect.stringContaining("Email: the invitation goes by email") });
  });
  it.each<[string, () => void, string]>([
    ["texts off", () => m.settings.mockResolvedValue({ send_waitlist_invitation_sms: false }), "Waitlist texts are turned off"],
    ["settings unreadable", () => m.settings.mockResolvedValue(null), "Waitlist texts are turned off"],
    ["no agreement", () => { m.lists.new_client_waitlist_entries = [{ id: "entry-1", name: "Sam", phone: "(416) 555-0123", sms_consent_at: null, sms_opted_out_at: null }]; }, "did not agree to texts"],
    ["no sender", () => m.sender.mockResolvedValue({ ok: false, reason: "no_active_sender" }), "no approved number"],
    ["night", () => m.inHours.mockReturnValue(false), "between 8 am and 9 pm"],
    ["US phone", () => m.blocked.mockResolvedValue(true), "US number"],
  ])("%s: the invitation still goes, by email only, and says why", async (_name, arrange, words) => {
    arrange();
    m.invite.mockResolvedValue({ outcome: { state: "committed", expiresAt: null, delivery: "accepted" } });
    const out = await simulator.inviteNextWaitlistPersonAction();
    expect(out).toMatchObject({ ok: false, note: expect.stringContaining("goes by email") });
    expect(out.message).toContain(words);
    expect(m.invite).toHaveBeenCalledTimes(1);
  });
  it("says why nobody was invited", async () => {
    expect((await simulator.inviteNextWaitlistPersonAction()).message).toContain("already has a live invitation");
    m.lists.services = [];
    expect((await simulator.inviteNextWaitlistPersonAction()).message).toContain("consultation service");
    m.lists.new_client_waitlist_entries = [];
    expect((await simulator.inviteNextWaitlistPersonAction()).message).toContain("Nobody is waiting");
  });
});

describe("Hone's review of a shared-number request", () => {
  it("answers through the real command, naming the simulator as who decided", async () => {
    expect((await simulator.answerSharedNumberReviewAction("approved")).ok).toBe(true);
    expect(m.decide).toHaveBeenLastCalledWith(expect.anything(), { requestId: "request-1", decidedBy: "synthetic-kappa-simulator", decision: "approved" });
    m.decide.mockResolvedValue("declined");
    expect((await simulator.answerSharedNumberReviewAction("declined")).ok).toBe(true);
    expect(m.decide).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ decision: "declined", reason: expect.stringContaining("Simulated decline") }));
  });
  it("tells the owner the recorded answer, ready or needs changes, and nothing for another answer", async () => {
    await simulator.answerSharedNumberReviewAction("approved");
    expect(m.ready).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ studioId: "studio-1", approvalId: "request-1" }));
    expect(m.changes).not.toHaveBeenCalled();
    m.decide.mockResolvedValue("declined");
    await simulator.answerSharedNumberReviewAction("declined");
    expect(m.changes).toHaveBeenCalledExactlyOnceWith({ studioId: "studio-1", decisionId: "request-1" });
    m.decide.mockResolvedValue("already_decided");
    await simulator.answerSharedNumberReviewAction("approved");
    expect(m.ready).toHaveBeenCalledOnce();
  });
  it("says plainly that no shared number takes this studio, and sends no ready notice", async () => {
    m.decide.mockResolvedValue("no_shared_number");
    expect(await simulator.answerSharedNumberReviewAction("approved")).toEqual({ ok: false, message: "Not approved. There is no shared number for this studio." });
    expect(m.ready).not.toHaveBeenCalled();
  });
  it("answers only a waiting request, with one of the two answers, and reports a failed write", async () => {
    expect((await simulator.answerSharedNumberReviewAction("paused" as never)).ok).toBe(false);
    m.request.mockResolvedValue({ state: { kind: "approved" }, requestId: "request-1" });
    expect((await simulator.answerSharedNumberReviewAction("declined")).ok).toBe(false);
    expect(m.decide).not.toHaveBeenCalled();
    m.request.mockResolvedValue({ state: { kind: "awaiting_approval", requestedAt: "x" }, requestId: "request-1" });
    m.decide.mockResolvedValue("already_decided");
    expect((await simulator.answerSharedNumberReviewAction("approved")).ok).toBe(false);
  });
});

describe("the client's own reminder choice", () => {
  it("a reminder text the client turned off is not sent, and an unreadable choice stops it", async () => {
    const send = () => simulator.sendSimulatedTextAction({ appointmentId: "visit-1", kind: "reminder_2h", carrier: "accepts" });
    m.choices.mockResolvedValue({ sms_24h: true, sms_2h: false, email_24h: true, email_2h: true, email_rebooking: true });
    expect((await send()).message).toBe("Not sent. This client turned this reminder text off.");
    m.choices.mockResolvedValue(null);
    expect((await send()).ok).toBe(false);
    expect(m.hours).not.toHaveBeenCalled();
  });
});
