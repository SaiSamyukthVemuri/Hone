import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HONE_ENV, US_STUDIO_ACCOUNT, US_SUB_SID } from "../../fixtures/twilio-accounts";

type Recorded = { url: string; method: string };
let calls: Recorded[] = [];
function stubFetch(responses: Array<{ status: number; json: unknown }>) {
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? "GET" });
      const res = responses[Math.min(i, responses.length - 1)];
      i += 1;
      return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.json } as unknown as Response;
    }),
  );
}
beforeEach(() => {
  calls = [];
  for (const [name, value] of Object.entries(HONE_ENV)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
async function reader() {
  return (await import("@/lib/sms/provider/twilio-provider")).twilioCampaignStatusReader(US_STUDIO_ACCOUNT);
}
const NUMBER = "+18445550123";
const PN = `PN${"a".repeat(32)}`;
const HH = `HH${"b".repeat(32)}`;
const owned = { status: 200, json: { incoming_phone_numbers: [{ sid: PN, phone_number: NUMBER }] } };
const NONE = { verificationSid: null, status: null, editAllowed: false, editExpiration: null, errorCodes: [], numberOwned: true };

describe("twilioCampaignStatusReader.readTollfreeVerification", () => {
  it("looks the number up on the studio's own account, then lists verifications filtered by that number's PN sid, GET only", async () => {
    stubFetch([owned, { status: 200, json: { verifications: [] } }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toEqual({ ok: true, verification: NONE });
    expect(calls.map((c) => c.method)).toEqual(["GET", "GET"]);
    const lookup = new URL(calls[0].url);
    expect(lookup.pathname).toBe(`/2010-04-01/Accounts/${US_SUB_SID}/IncomingPhoneNumbers.json`);
    expect(lookup.searchParams.get("PhoneNumber")).toBe(NUMBER);
    const list = new URL(calls[1].url);
    expect(`${list.origin}${list.pathname}`).toBe("https://messaging.twilio.com/v1/Tollfree/Verifications");
    expect(list.searchParams.get("TollfreePhoneNumberSid")).toBe(PN);
  });
  it("a number not on the account is reported as not owned, and the list is never read", async () => {
    stubFetch([{ status: 200, json: { incoming_phone_numbers: [] } }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toEqual({ ok: true, verification: { ...NONE, numberOwned: false } });
    expect(calls).toHaveLength(1);
  });
  it("a verification with no readable status is unparseable, never 'nothing filed'", async () => {
    stubFetch([owned, { status: 200, json: { verifications: [{ sid: HH }] } }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_response_unparseable" });
  });
  describe("an outage is a provider error, never a reason to revoke an approval", () => {
    const abort = () =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          calls.push({ url: String(url), method: "GET" });
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
        }),
      );
    it("a lookup that times out is provider_timeout, not 'not owned', and the list is never read", async () => {
      abort();
      expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_timeout" });
      expect(calls).toHaveLength(1);
    });
    it.each([
      [500, "provider_unavailable"],
      [503, "provider_unavailable"],
      [429, "provider_rate_limited"],
      [401, "provider_unauthorized"],
      [404, "provider_rejected"],
    ])("a lookup answering %i is %s, not 'not owned', even with an empty number list", async (status, code) => {
      stubFetch([{ status, json: { incoming_phone_numbers: [] } }]);
      expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code });
      expect(calls).toHaveLength(1);
    });
    it("a lookup with no number list at all is unparseable, not 'not owned'", async () => {
      stubFetch([{ status: 200, json: {} }]);
      expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_response_unparseable" });
    });
    it.each([
      [500, "provider_unavailable"],
      [429, "provider_rate_limited"],
      [404, "provider_rejected"],
    ])("a list request answering %i is %s, not 'no verification', even with an empty list", async (status, code) => {
      stubFetch([owned, { status, json: { verifications: [] } }]);
      expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code });
      expect(calls).toHaveLength(2);
    });
    it("a list request that times out is provider_timeout, not 'no verification'", async () => {
      let i = 0;
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          calls.push({ url: String(url), method: "GET" });
          if (i++ === 0) return { ok: true, status: 200, json: async () => owned.json } as unknown as Response;
          throw Object.assign(new Error("aborted"), { name: "AbortError" });
        }),
      );
      expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_timeout" });
    });
    it("a list with no verifications field is unparseable, not 'no verification'", async () => {
      stubFetch([owned, { status: 200, json: {} }]);
      expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_response_unparseable" });
    });
  });
  it("two numbers answering one lookup is a mismatch, never a guess", async () => {
    stubFetch([{ status: 200, json: { incoming_phone_numbers: [{ sid: PN, phone_number: NUMBER }, { sid: `PN${"c".repeat(32)}`, phone_number: NUMBER }] } }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_resource_mismatch" });
  });
  it("a lookup that answers for another number is unparseable", async () => {
    stubFetch([{ status: 200, json: { incoming_phone_numbers: [{ sid: PN, phone_number: "+18445550999" }] } }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_response_unparseable" });
  });
  it.each([[undefined], [null], [""], ["soon"], [7]])("a last day of %j is no last day", async (edit_expiration) => {
    stubFetch([owned, { status: 200, json: { verifications: [{ sid: HH, status: "TWILIO_REJECTED", edit_allowed: true, edit_expiration }] } }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: true, verification: { editAllowed: true, editExpiration: null } });
  });
  it("one verification: its sid, status, edit flag, last day and every carrier code from both fields, once each", async () => {
    stubFetch([
      owned,
      {
        status: 200,
        json: {
          verifications: [
            {
              sid: HH,
              status: "TWILIO_REJECTED",
              edit_allowed: true,
              edit_expiration: "2026-12-28T17:00:00Z",
              error_code: 30485,
              rejection_reason: "free text from the provider",
              rejection_reasons: [{ code: 30485, reason: "x" }, { code: "30489", reason: "y" }, { code: "not-a-code" }],
            },
          ],
        },
      },
    ]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toEqual({
      ok: true,
      verification: { verificationSid: HH, status: "TWILIO_REJECTED", editAllowed: true, editExpiration: "2026-12-28T17:00:00.000Z", errorCodes: [30485, 30489], numberOwned: true },
    });
  });
  it("more than one verification for the number is unparseable", async () => {
    stubFetch([owned, { status: 200, json: { verifications: [{ sid: HH, status: "IN_REVIEW" }, { sid: HH, status: "TWILIO_APPROVED" }] } }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_response_unparseable" });
  });
  it.each([
    [401, "provider_unauthorized"],
    [429, "provider_rate_limited"],
    [503, "provider_unavailable"],
  ])("HTTP %s from the list maps to %s", async (status, code) => {
    stubFetch([owned, { status, json: {} }]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code });
  });
  it("no credentials: no request at all", async () => {
    vi.stubEnv("TWILIO_HONE_AUTH_TOKEN", "");
    stubFetch([owned]);
    expect(await (await reader()).readTollfreeVerification({ phoneNumber: NUMBER })).toMatchObject({ ok: false, code: "provider_not_configured" });
    expect(calls).toHaveLength(0);
  });
});
