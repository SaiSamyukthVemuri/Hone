import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({
  sender: vi.fn(), resolve: vi.fn(), pause: vi.fn(), country: vi.fn(), reading: vi.fn(), registration: vi.fn(), listed: vi.fn(), request: vi.fn(),
}));
vi.mock("@/lib/sms/sender-status", async (orig) => ({ ...(await orig<Record<string, unknown>>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.resolve }));
vi.mock("@/lib/sms/studio-pause", () => ({ readStudioSmsPauseState: m.pause }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: m.country }));
vi.mock("@/lib/sms/sender-approval-read", () => ({ readOwnSenderReading: m.reading }));
vi.mock("@/lib/sms/kappa-carrier-review", () => ({ readSimulatedRegistration: m.registration }));
vi.mock("@/lib/sms/studio-allowlist", () => ({ studioMaySendSms: m.listed }));
vi.mock("@/lib/sms/shared-number-setup", () => ({ readSharedNumberSetup: m.request }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake" }));
import { textingOverview } from "@/lib/sms/texting-overview";
import { textingSetupView } from "@/lib/sms/texting-setup-view";
import { readTextingFacts } from "@/lib/sms/texting-overview-read";

const NUMBER = "+16045550100";
const read = () =>
  readTextingFacts({ session: {} as never, admin: {} as never, studio: { id: "s-1", send_confirmation_sms: true } });

beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  m.sender.mockResolvedValue({ ok: true, sender: { status: "active", phone_number: NUMBER } });
  m.resolve.mockResolvedValue({ ok: true, source: "studio", account: LEGACY, senderE164: NUMBER, messagingServiceSid: "MG-test" });
  m.pause.mockResolvedValue("not_paused");
  m.country.mockResolvedValue("CA");
  m.reading.mockResolvedValue({ approval: "approved", texting: "none", reason: null });
  m.listed.mockReturnValue(false);
  m.request.mockResolvedValue({ kind: "not_requested" });
});
afterEach(() => vi.unstubAllEnvs());

describe("readTextingFacts", () => {
  it("reads as on only from the sender the send path resolves", async () => {
    expect(textingOverview(await read()).state).toBe("active");
    m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender" });
    expect(textingOverview(await read()).state).toBe("not_live_yet");
    m.resolve.mockResolvedValue({ ok: false, reason: "ambiguous_active_sender" });
    expect(textingOverview(await read()).state).toBe("unavailable");
  });
  it("without provider credentials, or on a fenced site, nothing reads as on", async () => {
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    expect((await read()).delivery).toBe("not_connected");
    vi.stubEnv("VERCEL_ENV", "preview");
    expect((await read()).delivery).toBe("held_on_this_site");
  });
  it("on synthetic Kappa a synthetic number is practice, and its draft registration is a step for the owner", async () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    expect(textingOverview(await read()).state).toBe("practice");
    m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender" });
    m.reading.mockResolvedValue({ approval: "pending", texting: "none", reason: null });
    m.registration.mockResolvedValue("Draft");
    expect(textingOverview(await read()).state).toBe("details_needed");
  });
  it("reads the studio's request, and a studio on Hone's list is approved whatever its request says", async () => {
    expect((await read()).shared.kind).toBe("not_requested");
    m.request.mockResolvedValue({ kind: "declined", reason: null });
    expect((await read()).shared.kind).toBe("declined");
    m.listed.mockReturnValue(true);
    expect((await read()).shared.kind).toBe("approved");
  });
  it("a US studio never carries a shared-number state, listed or not, and its request is never read", async () => {
    m.country.mockResolvedValue("US");
    m.request.mockClear();
    m.request.mockResolvedValue({ kind: "awaiting_approval", requestedAt: "2026-12-21T20:00:00Z" });
    m.listed.mockReturnValue(true);
    expect((await read()).shared.kind).toBe("not_requested");
    expect(m.request).not.toHaveBeenCalled();
    m.country.mockResolvedValue("read_failed");
    expect((await read()).shared.kind).toBe("unreadable");
  });
  it("on synthetic Kappa being on the list is not an approval: the studio asks, as an unlisted one does", async () => {
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
    m.listed.mockReturnValue(true);
    expect((await read()).shared.kind).toBe("not_requested");
  });
  it("the carrier's reason for a refusal reaches the owner", async () => {
    m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender" });
    m.reading.mockResolvedValue({ approval: "rejected", texting: "none", reason: "Carrier codes: 30499" });
    const facts = await read();
    expect(facts.carrierReason).toBe("Carrier codes: 30499");
    expect(textingSetupView(facts, { sharedNumberOpen: true, ownNumberOpen: true, carrierFormOpen: true, resume: null })).toMatchObject({ kind: "changes_needed", refusal: { summary: { codes: [30499], unexplained: false } } });
  });
  it("a reached limit is told apart from a number that is not live yet", async () => {
    m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender", sendingClosed: true, limit: "month" });
    const facts = await read();
    expect(facts.limit).toBe("month");
    expect(textingSetupView(facts, { sharedNumberOpen: false, ownNumberOpen: true, carrierFormOpen: true, resume: null })).toMatchObject({ kind: "ready", texting: "limit_month" });
  });
  it("a read that throws is reported as not checked", async () => {
    m.pause.mockRejectedValue(new Error("down"));
    expect(textingOverview(await read()).state).toBe("unavailable");
  });
});
