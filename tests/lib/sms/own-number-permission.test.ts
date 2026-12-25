import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
vi.mock("server-only", () => ({}));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "live", pickerWebhookUrls: () => ({}) }));
vi.mock("@/lib/sms/test-phone-verification", () => ({ pickerVerificationProvider: () => ({}) }));
import { adoptExistingStudioSmsSender } from "@/lib/sms/adoption";
import { provisionStudioSmsSender } from "@/lib/sms/provisioning";
import { ownNumberSetupOpen } from "@/lib/sms/setup-availability";
import { sharedSenderPermission, studioMaySendSms, studioMaySetUpTexts } from "@/lib/sms/studio-allowlist";

const STUDIO = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const EXISTING = "2026-12-22T23:59:59.999Z";
const NEW = "2026-12-23T00:00:00.000Z";
const NUMBERS = { CA: { path: "dedicated", phoneNumber: "+16045550100" }, US: { path: "toll_free", phoneNumber: "+18445550123" } } as const;
class Claimed extends Error {}
const store = { claim: async () => { throw new Claimed(); } };
const attempt = async (run: typeof provisionStudioSmsSender | typeof adoptExistingStudioSmsSender, studioCreatedAt: string, country: "CA" | "US") => {
  try {
    const out = await run({ store, studioId: STUDIO, studioCreatedAt, actorUserId: "owner", country, areaCode: null, phoneNumber: NUMBERS[country].phoneNumber } as never);
    return "reason" in out ? out.reason : out.result;
  } catch (error) {
    if (error instanceof Claimed) return "accepted";
    throw error;
  }
};

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
  vi.stubEnv("TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL", "sms@example.test");
});
afterEach(() => vi.unstubAllEnvs());

type Case = [name: string, createdAt: string, shared: string, named: string | undefined, maySend: boolean, maySetUp: boolean];
const CASES: Case[] = [
  ["a studio from before: nobody by default", EXISTING, OTHER, undefined, false, false],
  ["a studio from before that already texts from the shared number", EXISTING, STUDIO, undefined, true, false],
  ["a studio from before, named", EXISTING, OTHER, STUDIO, false, true],
  ["a studio from before that already texts, named", EXISTING, STUDIO, STUDIO, true, true],
  ["a studio from before, another one named", EXISTING, OTHER, OTHER, false, false],
  ["a studio from before, empty list", EXISTING, OTHER, "  ", false, false],
  ["a studio from before, malformed list", EXISTING, OTHER, `${STUDIO},`, false, false],
  ["a studio from before, and never everyone at once", EXISTING, OTHER, "all", false, false],
  ["a studio from before, star", EXISTING, OTHER, "*", false, false],
  ["a studio created from that moment on", NEW, OTHER, undefined, false, true],
  ["a studio created later, whatever the list says", "2027-03-01T10:00:00.123456+00:00", OTHER, "nope", false, true],
  ["an unreadable creation time counts as before", "", OTHER, undefined, false, false],
];

describe.each(["CA", "US"] as const)("who may set up text messages in production (%s)", (country) => {
  it.each(CASES)("%s", async (_name, studioCreatedAt, shared, named, maySend, maySetUp) => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", shared);
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", named);
    const studio = { studioId: STUDIO, studioCreatedAt };
    expect(studioMaySetUpTexts(studio)).toBe(maySetUp);
    expect(ownNumberSetupOpen(studio, NUMBERS[country].path, country === "US" ? "us" : "ca")).toBe(maySetUp);
    const answer = maySetUp ? "accepted" : "studio_not_allowlisted";
    expect(await attempt(provisionStudioSmsSender, studioCreatedAt, country)).toBe(answer);
    expect(await attempt(adoptExistingStudioSmsSender, studioCreatedAt, country)).toBe(answer);
    expect(studioMaySendSms(STUDIO)).toBe(maySend);
    expect(sharedSenderPermission(STUDIO) === "allowed").toBe(maySend);
  });
});
