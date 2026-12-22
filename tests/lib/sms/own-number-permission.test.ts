import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.unmock("@/lib/sms/studio-allowlist");
vi.mock("server-only", () => ({}));
vi.mock("@/lib/sms/sender-picker", () => ({ pickerProviderKind: () => "live", pickerWebhookUrls: () => ({}) }));
vi.mock("@/lib/sms/test-phone-verification", () => ({ pickerVerificationProvider: () => ({}) }));
import { adoptExistingStudioSmsSender } from "@/lib/sms/adoption";
import { provisionStudioSmsSender } from "@/lib/sms/provisioning";
import { ownNumberSetupOpen } from "@/lib/sms/setup-availability";
import { sharedSenderPermission, studioMaySendSms, studioMaySetUpOwnNumber } from "@/lib/sms/studio-allowlist";

const STUDIO = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const NUMBERS = { CA: { path: "dedicated", phoneNumber: "+16045550100" }, US: { path: "toll_free", phoneNumber: "+18445550123" } } as const;
class Claimed extends Error {}
const store = { claim: async () => { throw new Claimed(); } };
const attempt = async (run: typeof provisionStudioSmsSender | typeof adoptExistingStudioSmsSender, country: "CA" | "US") => {
  try {
    const out = await run({ store, studioId: STUDIO, actorUserId: "owner", country, areaCode: null, phoneNumber: NUMBERS[country].phoneNumber } as never);
    return "reason" in out ? out.reason : out.result;
  } catch (error) {
    if (error instanceof Claimed) return "accepted";
    throw error;
  }
};

beforeEach(() => {
  vi.stubEnv("VERCEL_ENV", "production");
  vi.stubEnv("HONE_SMS_TOLLFREE_NOTIFICATION_EMAIL", "sms@example.test");
});
afterEach(() => vi.unstubAllEnvs());

const VALUES: [name: string, shared: string, own: string | undefined, mayShare: boolean, mayOwn: boolean][] = [
  ["listed for the shared number only", STUDIO, undefined, true, false],
  ["listed for both", STUDIO, STUDIO, true, true],
  ["listed for its own number only", OTHER, STUDIO, false, true],
  ["own number for all", OTHER, "all", false, true],
  ["own number for all, shared list malformed", "nope", "all", false, true],
  ["own number for another studio", OTHER, OTHER, false, false],
  ["none", OTHER, undefined, false, false],
  ["empty", OTHER, "  ", false, false],
  ["malformed: trailing comma", OTHER, `${STUDIO},`, false, false],
  ["malformed: all in capitals", OTHER, "ALL", false, false],
  ["malformed: all beside an id", OTHER, `all,${STUDIO}`, false, false],
  ["malformed: star", OTHER, "*", false, false],
];

describe.each(["CA", "US"] as const)("who may set up an own number in production (%s)", (country) => {
  it.each(VALUES)("%s", async (_name, shared, own, mayShare, mayOwn) => {
    vi.stubEnv("HONE_SMS_STUDIO_ALLOWLIST", shared);
    vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", own);
    expect(studioMaySetUpOwnNumber(STUDIO)).toBe(mayOwn);
    expect(ownNumberSetupOpen(STUDIO, NUMBERS[country].path)).toBe(mayOwn);
    const answer = mayOwn ? "accepted" : "studio_not_allowlisted";
    expect(await attempt(provisionStudioSmsSender, country)).toBe(answer);
    expect(await attempt(adoptExistingStudioSmsSender, country)).toBe(answer);
    expect(studioMaySendSms(STUDIO)).toBe(mayShare);
    expect(sharedSenderPermission(STUDIO) === "allowed").toBe(mayShare);
  });
});

it("only a studio id can hold the permission, even when everyone may", () => {
  vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", "all");
  for (const id of [null, undefined, 7]) expect(studioMaySetUpOwnNumber(id), String(id)).toBe(false);
});
