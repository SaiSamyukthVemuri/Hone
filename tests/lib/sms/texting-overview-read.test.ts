import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({
  sender: vi.fn(), resolve: vi.fn(), pause: vi.fn(), country: vi.fn(), reading: vi.fn(), listed: vi.fn(), rule: vi.fn(), plan: vi.fn(),
}));
vi.mock("@/lib/sms/sender-status", async (orig) => ({ ...(await orig<Record<string, unknown>>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.resolve }));
vi.mock("@/lib/sms/studio-pause", () => ({ readStudioSmsPauseState: m.pause }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: m.country }));
vi.mock("@/lib/sms/sender-approval-read", () => ({ readOwnSenderReading: m.reading }));
vi.mock("@/lib/sms/studio-allowlist", () => ({ studioMaySendSms: m.listed }));
vi.mock("@/lib/sms/shared-texting", () => ({ readSharedTexting: m.rule }));
vi.mock("@/lib/sms/own-number-plan", () => ({ readOwnNumberPlan: m.plan }));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "fake" }));
import { textingOverview } from "@/lib/sms/texting-overview";
import { textingSetupView } from "@/lib/sms/texting-setup-view";
import { ownerCanTurnOnTexts, readTextingFacts } from "@/lib/sms/texting-overview-read";

const NUMBER = "+16045550100";
const read = () =>
  readTextingFacts({ session: {} as never, admin: {} as never, studio: { id: "s-1", send_confirmation_sms: true } });

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("TWILIO_ACCOUNT_SID", "AC-test");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token-test");
  m.sender.mockResolvedValue({ ok: true, sender: { status: "active", phone_number: NUMBER } });
  m.resolve.mockResolvedValue({ ok: true, source: "studio", account: LEGACY, senderE164: NUMBER, messagingServiceSid: "MG-test" });
  m.pause.mockResolvedValue("not_paused");
  m.country.mockResolvedValue("CA");
  m.reading.mockResolvedValue({ approval: "approved", texting: "none", reason: null });
  m.listed.mockReturnValue(false);
  m.rule.mockResolvedValue({ state: "off", byItself: false });
  m.plan.mockResolvedValue("runs");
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
  it("asks the rule, and never asks it about the studio on Hone's list, which is offered nothing to turn on", async () => {
    expect((await read()).shared).toBe("off");
    expect(await ownerCanTurnOnTexts({} as never, "s-1")).toBe(true);
    m.rule.mockResolvedValue({ state: "no_plan", byItself: true });
    expect((await read()).shared).toBe("no_plan");
    expect(await ownerCanTurnOnTexts({} as never, "s-1")).toBe(false);
    m.rule.mockClear();
    m.listed.mockReturnValue(true);
    expect((await read()).shared).toBe("on");
    expect(await ownerCanTurnOnTexts({} as never, "s-1")).toBe(false);
    expect(m.rule).not.toHaveBeenCalled();
  });
  it("a US studio never carries a shared-number state, listed or not, and the rule is never asked", async () => {
    m.country.mockResolvedValue("US");
    m.rule.mockClear();
    m.listed.mockReturnValue(true);
    expect((await read()).shared).toBe("not_canadian");
    expect(m.rule).not.toHaveBeenCalled();
    m.country.mockResolvedValue("read_failed");
    expect((await read()).shared).toBe("unreadable");
  });
  it("the carrier's reason for a refusal reaches the owner", async () => {
    m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender" });
    m.reading.mockResolvedValue({ approval: "rejected", texting: "none", reason: "Carrier codes: 30499" });
    const facts = await read();
    expect(facts.carrierReason).toBe("Carrier codes: 30499");
    expect(textingSetupView(facts, { ownNumberOpen: true, carrierFormOpen: true, resume: null })).toMatchObject({ kind: "changes_needed", refusal: { summary: { codes: [30499], unexplained: false } } });
  });
  it("a US studio whose plan ended is told so with a link to its plan, and never while its number sends", async () => {
    m.country.mockResolvedValue("US");
    m.plan.mockResolvedValue("no_plan");
    expect((await read()).route.kind).toBe("own");
    m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender" });
    const facts = await read();
    expect(textingSetupView(facts, { ownNumberOpen: true, carrierFormOpen: true, resume: null })).toEqual({ kind: "closed", reason: "no_plan" });
    m.resolve.mockResolvedValue({ ok: false, reason: "read_failed" });
    expect(textingOverview(await read()).state).toBe("unavailable");
  });
  it("a reached limit is told apart from a number that is not live yet", async () => {
    m.resolve.mockResolvedValue({ ok: false, reason: "no_active_sender", sendingClosed: true, limit: "month" });
    const facts = await read();
    expect(facts.limit).toBe("month");
    expect(textingSetupView(facts, { ownNumberOpen: true, carrierFormOpen: true, resume: null })).toMatchObject({ kind: "ready", texting: "limit_month" });
  });
  it("a read that throws is reported as not checked", async () => {
    m.pause.mockRejectedValue(new Error("down"));
    expect(textingOverview(await read()).state).toBe("unavailable");
  });
});
