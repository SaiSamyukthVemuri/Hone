import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
type Recorded = { url: string; method: string; body: string | null };
let calls: Recorded[] = [];
function stubFetch(responses: Array<{ status: number; json: unknown }>) {
  let i = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({
        url: String(url),
        method: init?.method ?? "GET",
        body: typeof init?.body === "string" ? init.body : null,
      });
      const res = responses[Math.min(i, responses.length - 1)];
      i += 1;
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async () => res.json,
      } as unknown as Response;
    }),
  );
}
beforeEach(async () => {
  calls = [];
  vi.stubEnv("TWILIO_ACCOUNT_SID", "ACtest");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "sekrit");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
async function adapter() {
  const mod = await import("@/lib/sms/provider/twilio-provider");
  return mod.twilioProvisioningProvider;
}
const MG = (c: string) => `MG${c.repeat(32)}`;
describe("isNumberAvailable", () => {
  it.each([
    ["+14165550100", true],
    ["+14165550999", false],
  ])("sends DIGITS to Contains, never the token, and compares the E.164 response %s", async (listed, available) => {
    stubFetch([{ status: 200, json: { available_phone_numbers: [{ phone_number: listed }] } }]);
    const provider = await adapter();
    const res = await provider.isNumberAvailable({
      country: "CA",
      phoneNumber: "+14165550100",
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.available).toBe(available);
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("Contains")).toBe("14165550100");
    for (const call of calls) expect(`${call.url} ${call.body ?? ""}`).not.toContain("sekrit");
  });
});
describe("purchaseNumber", () => {
  it.each([
    [21421, "number_no_longer_available"],
    [21422, "number_no_longer_available"],
    [21452, "number_no_longer_available"],
    [21649, "provider_rejected"],
  ])("maps Twilio code %i to %s", async (code, expected) => {
    stubFetch([{ status: 400, json: { code } }]);
    const provider = await adapter();
    const res = await provider.purchaseNumber({
      claimKey: `hone-sms-${"a".repeat(32)}`,
      phoneNumber: "+14165550100",
    });
    expect(res).toMatchObject({ ok: false, code: expected });
  });
  it("asks for the EXACT number and never an area code", async () => {
    stubFetch([
      { status: 201, json: { sid: `PN${"a".repeat(32)}`, phone_number: "+14165550100" } },
    ]);
    const provider = await adapter();
    await provider.purchaseNumber({
      claimKey: `hone-sms-${"b".repeat(32)}`,
      phoneNumber: "+14165550100",
    });
    const body = new URLSearchParams(calls[0].body ?? "");
    expect(body.get("PhoneNumber")).toBe("+14165550100");
    expect(body.get("AreaCode")).toBeNull();
    expect(body.get("FriendlyName")).toContain("hone-sms-");
  });
});
describe("lookupResourcesByClaim", () => {
  const claimKey = `hone-sms-${"c".repeat(32)}`;
  const tag = `hone-sms-claim:${claimKey}`;
  const noNumbers = { status: 200, json: { incoming_phone_numbers: [] } };
  it("follows pagination and finds a service on a later page", async () => {
    stubFetch([
      noNumbers,
      {
        status: 200,
        json: {
          services: [{ sid: MG("1"), friendly_name: "someone else" }],
          meta: { next_page_url: "https://messaging.twilio.com/v1/Services?Page=1" },
        },
      },
      {
        status: 200,
        json: {
          services: [{ sid: MG("2"), friendly_name: tag }],
          meta: { next_page_url: null },
        },
      },
    ]);
    const provider = await adapter();
    const res = await provider.lookupResourcesByClaim(claimKey);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.found.messagingServiceSid).toBe(MG("2"));
  });
  it.each([
    ["no pagination metadata", { services: [] }],
    ["a cursor off Twilio's host", { services: [], meta: { next_page_url: "https://elsewhere.example/Services" } }],
  ])("FAILS CLOSED on %s rather than calling it the end", async (_name, page) => {
    stubFetch([noNumbers, { status: 200, json: page }]);
    const provider = await adapter();
    expect(await provider.lookupResourcesByClaim(claimKey)).toMatchObject({
      ok: false,
      code: "provider_response_unparseable",
    });
  });
  it("accepts an explicit null cursor as the genuine last page", async () => {
    stubFetch([noNumbers, { status: 200, json: { services: [], meta: { next_page_url: null } } }]);
    const provider = await adapter();
    const res = await provider.lookupResourcesByClaim(claimKey);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.found.messagingServiceSid).toBeNull();
  });
  it("refuses to choose when one claim carries two numbers", async () => {
    stubFetch([
      {
        status: 200,
        json: {
          incoming_phone_numbers: [
            { sid: `PN${"a".repeat(32)}`, phone_number: "+14165550100" },
            { sid: `PN${"b".repeat(32)}`, phone_number: "+14165550101" },
          ],
        },
      },
    ]);
    const provider = await adapter();
    expect(await provider.lookupResourcesByClaim(claimKey)).toMatchObject({
      ok: false,
      code: "provider_resource_mismatch",
    });
  });
});
describe("credentials", () => {
  it("refuses to call anything at all when unconfigured", async () => {
    vi.stubEnv("TWILIO_ACCOUNT_SID", "");
    vi.stubEnv("TWILIO_AUTH_TOKEN", "");
    stubFetch([{ status: 200, json: {} }]);
    const provider = await adapter();
    expect(
      await provider.isNumberAvailable({ country: "CA", phoneNumber: "+14165550100" }),
    ).toMatchObject({ ok: false, code: "provider_not_configured" });
    expect(calls).toHaveLength(0);
  });
});
const PN = (c: string) => `PN${c.repeat(32)}`;
const NUMBER = "+14165550100";
const ownedOk = { status: 200, json: { incoming_phone_numbers: [{ sid: PN("a"), phone_number: NUMBER }] } };
const memberPage = { status: 200, json: { services: [{ sid: MG("b") }], meta: { next_page_url: null } } };
const lookup = async () =>
  (await adapter()).lookupOwnedNumber({
    phoneNumber: NUMBER,
    expectedMessagingServiceSid: MG("b"),
  });
describe("lookupOwnedNumber: read-only census", () => {
  it("IN_EXPECTED_SERVICE when the probe says the number is a member, using GETs only", async () => {
    stubFetch([ownedOk, memberPage, { status: 200, json: {} }]);
    const r = await lookup();
    expect(r.ok && r.facts.association).toEqual({
      kind: "in_expected_service",
      messagingServiceSid: MG("b"),
    });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.every((c) => c.body === null)).toBe(true);
  });
  it.each([
    ["a malformed SID", [{ sid: MG("b") }, { sid: "MG-not-a-sid" }]],
    ["an entry that is not an object", [{ sid: MG("b") }, "not-an-object"]],
    ["a missing SID", [{ sid: MG("b") }, { friendly_name: "no sid here" }]],
    ["only a garbage entry", [{ sid: "garbage" }]],
  ])("%s fails the census closed, never not_associated", async (_name, services) => {
    stubFetch([ownedOk, { status: 200, json: { services, meta: { next_page_url: null } } }]);
    const r = await lookup();
    expect(r.ok && r.facts.association).toEqual({
      kind: "unavailable",
      reason: "service_page_unparseable",
    });
  });
  it("an unreadable pagination cursor is UNAVAILABLE, never absence", async () => {
    stubFetch([ownedOk, { status: 200, json: { services: [], meta: { next_page_url: 12345 } } }]);
    const r = await lookup();
    expect(r.ok && r.facts.association).toEqual({
      kind: "unavailable",
      reason: "service_pagination_unreadable",
    });
  });
  it("NOT_ASSOCIATED only after a complete, fully-readable census", async () => {
    stubFetch([ownedOk, memberPage, { status: 404, json: {} }]);
    const r = await lookup();
    expect(r.ok && r.facts.association).toEqual({ kind: "not_associated" });
  });
  it("a number this account does not own reports no SID", async () => {
    stubFetch([{ status: 200, json: { incoming_phone_numbers: [] } }]);
    const r = await lookup();
    expect(r.ok && r.facts.phoneNumberSid).toBeNull();
  });
});
describe("readMessagingServiceConfig: read-only", () => {
  it("issues a GET and returns the current URLs without writing", async () => {
    stubFetch([
      { status: 200, json: { inbound_request_url: "https://hone.care/in", status_callback: "https://hone.care/st" } },
    ]);
    const r = await (await adapter()).readMessagingServiceConfig({ messagingServiceSid: MG("b") });
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(r.ok && r.config).toEqual({
      inboundRequestUrl: "https://hone.care/in",
      statusCallbackUrl: "https://hone.care/st",
    });
  });
});
const send = async (fromPhoneNumber?: string) =>
  (await adapter()).sendProvisioningTest({
    messagingServiceSid: MG("b"),
    to: "+14165559999",
    body: "test",
    ...(fromPhoneNumber ? { fromPhoneNumber } : {}),
  });
describe("sendProvisioningTest: naming the sender on the wire (WILLOW ADOPTION)", () => {
  it.each([NUMBER, undefined])("POSTs From only when a sender is named (%s)", async (from) => {
    stubFetch([{ status: 201, json: { sid: "SM1", from: NUMBER } }]);
    await send(from);
    const body = new URLSearchParams(calls[0].body ?? "");
    expect(body.get("MessagingServiceSid")).toBe(MG("b"));
    expect(body.get("From")).toBe(from ?? null);
    expect(body.get("To")).toBe("+14165559999");
    expect(calls[0].method).toBe("POST");
  });
  it("a provider rejection of the named From surfaces as a failure", async () => {
    stubFetch([{ status: 400, json: { code: 21606, message: "From not in pool" } }]);
    expect((await send(NUMBER)).ok).toBe(false);
  });
});
describe("sendProvisioningTest: the reported sender is secondary", () => {
  it.each([NUMBER, "+14165550777"])("returns the reported sender %s, not the request", async (from) => {
    stubFetch([{ status: 201, json: { sid: "SM1", from } }]);
    const r = await send();
    expect(r.ok && r.sentFrom).toBe(from);
    expect(calls).toHaveLength(1);
  });
  it("an absent or unparseable sender is null, never invented", async () => {
    for (const from of [undefined, null, "", "not-a-number", 42]) {
      stubFetch([{ status: 201, json: { sid: "SM1", from } }]);
      const r = await send();
      expect(r.ok && r.sentFrom, String(from)).toBeNull();
    }
  });
});
describe("lookupOwnedNumber: provider failures keep their classification", () => {
  it.each([
    ["service-list 401", [{ status: 401, json: {} }], "provider_unauthorized", false],
    ["service-list 403", [{ status: 403, json: {} }], "provider_unauthorized", false],
    ["membership-probe 401", [memberPage, { status: 401, json: {} }], "provider_unauthorized", false],
    ["membership-probe 403", [memberPage, { status: 403, json: {} }], "provider_unauthorized", false],
    ["service-list 500", [{ status: 500, json: {} }], "provider_unavailable", true],
  ])("%s -> %s (retryable: %s), never absence", async (_name, rest, code, retryable) => {
    stubFetch([ownedOk, ...rest]);
    const r = await lookup();
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe(code);
    expect(!r.ok && r.retryable).toBe(retryable);
  });
  it("service-list 429 stays rate-limited, not an incomplete census", async () => {
    stubFetch([ownedOk, { status: 429, json: {} }]);
    const r = await lookup();
    expect(!r.ok && r.code).toBe("provider_rate_limited");
  });
});
