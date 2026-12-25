import { afterEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
vi.mock("server-only", () => ({}));
const m = vi.hoisted(() => ({ sender: vi.fn(), resolve: vi.fn() }));
vi.mock("@/lib/sms/sender-status", async (load) => ({ ...(await load<object>()), readOwnStudioSmsSender: m.sender }));
vi.mock("@/lib/sms/studio-sender", () => ({ resolveStudioSmsSender: m.resolve }));
vi.mock("@/lib/sms/studio-pause", () => ({ readStudioSmsPauseState: async () => "not_paused" }));
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: async () => "CA" }));
vi.mock("@/lib/sms/sender-approval-read", () => ({ readOwnSenderReading: async () => ({ approval: "approved", texting: "none", reason: null }) }));
vi.mock("@/lib/sms/shared-number-setup", () => ({ readSharedNumberSetup: async () => ({ kind: "not_requested" }) }));
import { textingOverview } from "@/lib/sms/texting-overview";
import { readTextingFacts } from "@/lib/sms/texting-overview-read";
import { outboundSmsDeliveryAuthorized } from "@/lib/sms/twilio";

const env = (e: Record<string, string>) => e as unknown as NodeJS.ProcessEnv;
const creds = { TWILIO_ACCOUNT_SID: `AC${"1".repeat(32)}`, TWILIO_AUTH_TOKEN: "synthetic" };

describe("Codex P2: the owner card's live-texting gate is the delivery gate, not provisioning", () => {
  it("production with provider credentials may deliver, whatever the provisioning switch says", () => {
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "production" }))).toBe(true);
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "production", TWILIO_HONE_REGISTRATION_ENABLED: "false" }))).toBe(true);
  });
  it("a preview is fenced unless non-production sends are allowed, even with provisioning armed", () => {
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "preview", TWILIO_HONE_REGISTRATION_ENABLED: "true" }))).toBe(false);
    expect(outboundSmsDeliveryAuthorized(env({ ...creds, VERCEL_ENV: "preview", HONE_SMS_NON_PRODUCTION_SENDS: "allow" }))).toBe(true);
  });
  it("no provider credentials means nothing is delivered", () => {
    expect(outboundSmsDeliveryAuthorized(env({ VERCEL_ENV: "production" }))).toBe(false);
  });
});

describe("the owner's overview claims live texting only through that gate", () => {
  const SYNTHETIC = "+16045550100";
  const REAL_SHAPED = "+16042223333";
  const GATE_ENV = ["VERCEL_ENV", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_HONE_REGISTRATION_ENABLED", "HONE_SMS_NON_PRODUCTION_SENDS", "KAPPA_OWNER_ACCEPTANCE"];
  const overview = async (vars: Record<string, string>, phone = SYNTHETIC) => {
    for (const name of GATE_ENV) vi.stubEnv(name, vars[name] ?? "");
    m.sender.mockResolvedValue({ ok: true, sender: { status: "active", phone_number: phone } });
    m.resolve.mockResolvedValue({ ok: true, source: "studio", account: LEGACY, messagingServiceSid: "MG-test", senderE164: phone });
    const facts = await readTextingFacts({ session: {} as never, admin: {} as never, studio: { id: "s-1", send_confirmation_sms: true } });
    const { state, delivers } = textingOverview(facts);
    return { delivery: facts.delivery, state, delivers };
  };
  afterEach(() => vi.unstubAllEnvs());

  it.each(["", "false", "true"])("production with credentials reads as on (provisioning switch: '%s')", async (armed) => {
    expect(await overview({ ...creds, VERCEL_ENV: "production", TWILIO_HONE_REGISTRATION_ENABLED: armed })).toEqual({ delivery: "live", state: "active", delivers: true });
  });
  it("a preview with provisioning armed never reads as on; allowing its sends does", async () => {
    const preview = { ...creds, VERCEL_ENV: "preview" };
    expect(await overview({ ...preview, TWILIO_HONE_REGISTRATION_ENABLED: "true" })).toEqual({ delivery: "held_on_this_site", state: "not_live_yet", delivers: false });
    expect(await overview({ ...preview, HONE_SMS_NON_PRODUCTION_SENDS: "allow" })).toEqual({ delivery: "live", state: "active", delivers: true });
  });
  it("no provider credentials never reads as on, even with provisioning armed", async () => {
    expect(await overview({ VERCEL_ENV: "production", TWILIO_HONE_REGISTRATION_ENABLED: "true" })).toEqual({ delivery: "not_connected", state: "not_live_yet", delivers: false });
  });
  it("synthetic Kappa is practice for a fictional number only, and never claims a client is reached", async () => {
    const kappa = { ...creds, VERCEL_ENV: "production", KAPPA_OWNER_ACCEPTANCE: "true" };
    expect(await overview(kappa)).toEqual({ delivery: "practice", state: "practice", delivers: false });
    expect(await overview(kappa, REAL_SHAPED)).toEqual({ delivery: "held_on_this_site", state: "not_live_yet", delivers: false });
  });
});
