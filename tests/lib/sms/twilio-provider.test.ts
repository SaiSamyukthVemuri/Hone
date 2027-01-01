import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HONE_OPEN_ENV, LEGACY, US_STUDIO_ACCOUNT, US_SUB_SID } from "@/tests/fixtures/twilio-accounts";
type Recorded = { url: string; method: string; body: string | null };
const alerts = vi.hoisted(() => vi.fn(async (_alert: Record<string, unknown>) => {}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: alerts }));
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
  alerts.mockClear();
  vi.stubEnv("TWILIO_ACCOUNT_SID", "ACtest");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "sekrit");
  for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
async function adapter(account = LEGACY) {
  const mod = await import("@/lib/sms/provider/twilio-provider");
  return mod.twilioProvisioningProvider(account);
}
const MG = (c: string) => `MG${c.repeat(32)}`;
describe("isNumberAvailable", () => {
  it("sends DIGITS to Contains, never the E.164 plus", async () => {
    stubFetch([
      { status: 200, json: { available_phone_numbers: [{ phone_number: "+14165550100" }] } },
    ]);
    const provider = await adapter();
    const res = await provider.isNumberAvailable({
      country: "CA",
      phoneNumber: "+14165550100",
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.available).toBe(true);
    const url = new URL(calls[0].url);
    expect(url.searchParams.get("Contains")).toBe("14165550100");
    expect(url.searchParams.get("Contains")).not.toContain("+");
  });
  it("still compares the RESPONSE in E.164, where the provider does speak it", async () => {
    stubFetch([
      { status: 200, json: { available_phone_numbers: [{ phone_number: "+14165550999" }] } },
    ]);
    const provider = await adapter();
    const res = await provider.isNumberAvailable({
      country: "CA",
      phoneNumber: "+14165550100",
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.available).toBe(false);
  });
});
describe("accountHoldsNumber", () => {
  it.each([[[], false], [[{ sid: "any" }], true]])("%j in the account: %s, whatever key it was bought under", async (incoming_phone_numbers, holds) => {
    stubFetch([{ status: 200, json: { incoming_phone_numbers, next_page_uri: null } }]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).accountHoldsNumber()).toEqual({ ok: true, holds });
    expect([calls[0].method, new URL(calls[0].url).search]).toEqual(["GET", "?PageSize=1"]);
  });
  it.each([[200, {}], [500, {}], [401, {}]])("status %i with %j is no answer", async (status, json) => {
    stubFetch([{ status, json }]);
    expect((await (await adapter(US_STUDIO_ACCOUNT)).accountHoldsNumber()).ok).toBe(false);
  });
});
describe("purchaseNumber", () => {
  it("requires a fresh affirmative decision after preparation and before the order", async () => {
    stubFetch([{ status: 201, json: { sid: `PN${"a".repeat(32)}`, phone_number: "+18445550100" } }]);
    const authorize = vi.fn(async () => {
      expect(calls.filter((r) => r.method === "POST")).toHaveLength(0);
      return false;
    });
    const provider = await adapter(US_STUDIO_ACCOUNT);
    const input = { claimKey: `hone-sms-${"a".repeat(32)}`, phoneNumber: "+18445550100", authorize };
    expect(await provider.purchaseNumber(input)).toMatchObject({ ok: false, code: "purchase_refused" });
    expect(authorize).toHaveBeenCalledOnce();
    expect(calls.filter((r) => r.method === "POST")).toHaveLength(0);
    expect(alerts).not.toHaveBeenCalled();
  });
  it("does not reserve a purchase before preparation can succeed", async () => {
    stubFetch([{ status: 500, json: {} }]);
    vi.stubEnv("TWILIO_HONE_REGISTRATION_ENABLED", "false");
    const authorize = vi.fn(async () => true);
    const input = { claimKey: `hone-sms-${"a".repeat(32)}`, phoneNumber: "+18445550100", authorize };
    expect(await (await adapter(US_STUDIO_ACCOUNT)).purchaseNumber(input)).toMatchObject({ ok: false });
    expect(authorize).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
  it.each([21421, 21422, 21452])(
    "maps Twilio code %i to number_no_longer_available",
    async (code) => {
      stubFetch([{ status: 400, json: { code } }]);
      const provider = await adapter(US_STUDIO_ACCOUNT);
      const res = await provider.purchaseNumber({
        authorize: async () => true,
        claimKey: `hone-sms-${"a".repeat(32)}`,
        phoneNumber: "+14165550100",
      });
      expect(res).toMatchObject({ ok: false, code: "number_no_longer_available" });
    },
  );
  it("does NOT tell the owner to pick another number for an unrelated 400", async () => {
    stubFetch([{ status: 400, json: { code: 21649 } }]);
    const provider = await adapter(US_STUDIO_ACCOUNT);
    const res = await provider.purchaseNumber({
      authorize: async () => true,
      claimKey: `hone-sms-${"a".repeat(32)}`,
      phoneNumber: "+14165550100",
    });
    expect(res).toEqual({ ok: false, code: "purchase_refused", retryable: true });
  });
  it.each([400, 402, 403, 404])("a purchase Twilio refuses (%i) can be tried again, and Hone's operators are told once a day for each account", async (status) => {
    stubFetch([{ status, json: { code: 20099, message: "Account balance is too low" } }]);
    const order = { authorize: async () => true, claimKey: `hone-sms-${"a".repeat(32)}`, phoneNumber: "+18445550100" };
    expect(await (await adapter(US_STUDIO_ACCOUNT)).purchaseNumber(order)).toEqual({ ok: false, code: "purchase_refused", retryable: true });
    expect(alerts).toHaveBeenCalledTimes(1);
    expect(alerts.mock.calls[0]![0]).toMatchObject({ severity: "critical", event: "sms_number_not_bought", safeDetails: { status, twilio_code: 20099 }, dedupeKey: expect.stringMatching(/^AC[0-9a-f]{32}:\d{4}-\d{2}-\d{2}$/i) });
    expect(JSON.stringify(alerts.mock.calls)).not.toMatch(/8445550100|balance is too low/);
  });
  it.each([403, 404, 500, 200])("a form that Twilio does not open (%i) tells Hone's operators once a day for each account", async (status) => {
    const { twilioTollfreeInquiryStarter, twilioCustomerProfileProvider } = await import("@/lib/sms/provider/twilio-provider");
    stubFetch([{ status, json: {} }, { status, json: {} }]);
    expect((await twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT).startTollfreeInquiry({ phoneNumber: "+18445550100", notificationEmail: "n@hone.test", businessType: "business" })).ok).toBe(false);
    expect((await twilioCustomerProfileProvider(US_STUDIO_ACCOUNT).startCustomerProfileInquiry({ primaryProfileSid: `BU${"1".repeat(32)}`, notificationEmail: "n@hone.test", resumeCustomerId: null })).ok).toBe(false);
    expect(alerts.mock.calls.map(([alert]) => alert)).toEqual(["toll_free", "business_profile"].map((form) => expect.objectContaining({
      severity: "critical", event: "sms_form_not_opened", safeDetails: { form, status }, dedupeKey: expect.stringMatching(new RegExp(`^${form}:AC[0-9a-f]{32}:\\d{4}-\\d{2}-\\d{2}$`, "i")),
    })));
    expect(JSON.stringify(alerts.mock.calls)).not.toMatch(/8445550100|n@hone\.test/);
  });
  it("a request that Twilio has closed (409) has its own way and alerts nobody", async () => {
    const { twilioTollfreeInquiryStarter } = await import("@/lib/sms/provider/twilio-provider");
    stubFetch([{ status: 409, json: {} }]);
    expect(await twilioTollfreeInquiryStarter(US_STUDIO_ACCOUNT).startTollfreeInquiry({ phoneNumber: "+18445550100", notificationEmail: "n@hone.test", businessType: "business" })).toMatchObject({ ok: false, code: "tollfree_request_closed" });
    expect(alerts).not.toHaveBeenCalled();
  });
  it("a number taken meanwhile, and a Twilio that does not answer, alert nobody", async () => {
    for (const answer of [{ status: 400, json: { code: 21422 } }, { status: 503, json: {} }]) {
      stubFetch([answer]);
      await (await adapter(US_STUDIO_ACCOUNT)).purchaseNumber({ authorize: async () => true, claimKey: `hone-sms-${"a".repeat(32)}`, phoneNumber: "+18445550100" });
    }
    expect(alerts).not.toHaveBeenCalled();
  });
  it("asks for the EXACT number and never an area code", async () => {
    stubFetch([
      { status: 201, json: { sid: `PN${"a".repeat(32)}`, phone_number: "+14165550100", account_sid: US_SUB_SID, friendly_name: `hone-sms-claim:hone-sms-${"b".repeat(32)}` } },
    ]);
    const provider = await adapter(US_STUDIO_ACCOUNT);
    await provider.purchaseNumber({
      authorize: async () => true,
      claimKey: `hone-sms-${"b".repeat(32)}`,
      phoneNumber: "+14165550100",
    });
    const body = new URLSearchParams(calls[0].body ?? "");
    expect(body.get("PhoneNumber")).toBe("+14165550100");
    expect(body.get("AreaCode")).toBeNull();
    expect(body.get("FriendlyName")).toContain("hone-sms-");
  });
  it("buys on the studio's own account, and never on the older one", async () => {
    stubFetch([{ status: 201, json: { sid: `PN${"a".repeat(32)}`, phone_number: "+18445550100", account_sid: US_SUB_SID, friendly_name: `hone-sms-claim:hone-sms-${"b".repeat(32)}` } }]);
    const order = { authorize: async () => true, claimKey: `hone-sms-${"b".repeat(32)}`, phoneNumber: "+18445550100" };
    expect(await (await adapter(LEGACY)).purchaseNumber(order)).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).purchaseNumber(order)).toMatchObject({ ok: true });
    expect(new URL(calls[0].url).pathname).toContain(US_SUB_SID);
  });
});
describe("exact claim and attachment proof", () => {
  const claimKey = `hone-sms-${"d".repeat(32)}`;
  const tag = `hone-sms-claim:${claimKey}`;
  const pn = `PN${"a".repeat(32)}`;
  const mg = MG("b");
  const phone = "+18445550100";
  const number = { sid: pn, friendly_name: tag, account_sid: US_SUB_SID, phone_number: phone };
  const membership = { sid: pn, service_sid: mg, account_sid: US_SUB_SID, phone_number: phone };
  const service = { sid: mg, account_sid: US_SUB_SID, friendly_name: tag };
  const target = { messagingServiceSid: mg, phoneNumberSid: pn, phoneNumber: phone };
  const order = { authorize: async () => true, claimKey, phoneNumber: phone };

  it("finds exactly the tagged number and service on this account", async () => {
    stubFetch([
      { status: 200, json: { incoming_phone_numbers: [number], next_page_uri: null } },
      { status: 200, json: { services: [service], meta: { next_page_url: null } } },
    ]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).lookupResourcesByClaim(claimKey)).toEqual({ ok: true, found: target });
  });

  it.each([
    { incoming_phone_numbers: [{ ...number, friendly_name: tag + "x" }], next_page_uri: null },
    { incoming_phone_numbers: [{ ...number, account_sid: "other" }], next_page_uri: null },
    { incoming_phone_numbers: [number], next_page_uri: "/more" },
    { incoming_phone_numbers: [] },
  ])("holds a mismatched or incomplete claim response %#", async (json) => {
    stubFetch([{ status: 200, json }]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).lookupResourcesByClaim(claimKey)).toMatchObject({ ok: false, retryable: false });
    expect(calls.map((r) => r.method)).toEqual(["GET"]);
  });

  it.each([{ ...service, account_sid: "other" }, { ...service, friendly_name: null }])(
    "stops when the service on the claim cannot be verified %#", async (item) => {
      stubFetch([
        { status: 200, json: { incoming_phone_numbers: [number], next_page_uri: null } },
        { status: 200, json: { services: [item], meta: { next_page_url: null } } },
      ]);
      expect(await (await adapter(US_STUDIO_ACCOUNT)).lookupResourcesByClaim(claimKey)).toMatchObject({ ok: false, retryable: false });
    },
  );

  it.each([{ account_sid: "other" }, { friendly_name: tag + "x" }, { phone_number: "+18445550101" }])(
    "refuses a purchase reply from a different order %#", async (patch) => {
      stubFetch([{ status: 201, json: { ...number, ...patch } }]);
      expect(await (await adapter(US_STUDIO_ACCOUNT)).purchaseNumber(order)).toMatchObject({
        ok: false, code: "provider_resource_mismatch", retryable: false,
      });
      expect(calls).toHaveLength(1);
    },
  );

  it("does not reserve after the managed handoff closes during preparation", async () => {
    const { twilioProvisioningProvider } = await import("@/lib/sms/provider/twilio-provider");
    const reserve = vi.fn(async () => true);
    const fresh = vi.fn(async () => false);
    stubFetch([{ status: 201, json: number }]);
    const provider = twilioProvisioningProvider(US_STUDIO_ACCOUNT, fresh);
    expect(await provider.purchaseNumber({ ...order, authorize: reserve })).toMatchObject({ ok: false });
    expect(fresh).toHaveBeenCalledOnce();
    expect(reserve).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("records only a confirmed decline with the exact provider status and numeric code", async () => {
    const recordRefusal = vi.fn(async () => true);
    const provider = await adapter(US_STUDIO_ACCOUNT);
    stubFetch([{ status: 400, json: { status: 400, code: 21422 } }]);
    expect(await provider.purchaseNumber({ ...order, recordRefusal })).toMatchObject({ ok: false, code: "number_no_longer_available" });
    expect(recordRefusal).toHaveBeenCalledExactlyOnceWith(400, 21422);
  });

  it.each([
    { status: 400, json: {} },
    { status: 400, json: { status: 500, code: 21422 } },
    { status: 402, json: { status: 402, code: "21422" } },
    { status: 502, json: { status: 502, code: 21422 } },
    { status: 201, json: {} },
  ])("keeps ambiguous order %# held", async (response) => {
    const recordRefusal = vi.fn(async () => true);
    stubFetch([response]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).purchaseNumber({ ...order, recordRefusal })).toMatchObject({ ok: false });
    expect(recordRefusal).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
  });

  it("an unrecorded refusal does not authorize releasing the number", async () => {
    stubFetch([{ status: 400, json: { status: 400, code: 21422 } }]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).purchaseNumber({ ...order, recordRefusal: async () => false })).toMatchObject({
      ok: false, code: "provider_resource_mismatch", retryable: false,
    });
  });

  it("accepts one exact service membership after a conflict without repeating the attachment", async () => {
    stubFetch([{ status: 409, json: {} }, { status: 200, json: membership }]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).attachNumberToService(target)).toEqual({ ok: true });
    expect(calls.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
      ["POST", `/v1/Services/${mg}/PhoneNumbers`], ["GET", `/v1/Services/${mg}/PhoneNumbers/${pn}`],
    ]);
  });

  it.each([
    { status: 404, json: {} },
    { status: 200, json: { ...membership, account_sid: "other" } },
    { status: 200, json: { ...membership, service_sid: MG("f") } },
    { status: 200, json: { ...membership, sid: `PN${"e".repeat(32)}` } },
    { status: 200, json: { ...membership, phone_number: "+18445550101" } },
  ])("keeps an unresolved conflict on hold %#", async (answer) => {
    stubFetch([{ status: 409, json: {} }, answer]);
    expect(await (await adapter(US_STUDIO_ACCOUNT)).attachNumberToService(target)).toMatchObject({ ok: false, retryable: false });
    expect(calls.map((r) => r.method)).toEqual(["POST", "GET"]);
  });

  it("checks a new service and attachment even on success responses", async () => {
    stubFetch([
      { status: 201, json: { ...service, friendly_name: "other" } },
      { status: 201, json: service },
      { status: 201, json: { ...membership, service_sid: MG("a") } },
      { status: 201, json: membership },
    ]);
    const provider = await adapter(US_STUDIO_ACCOUNT);
    const create = { claimKey, serviceLabel: "Synthetic" };
    expect(await provider.createMessagingService(create)).toMatchObject({ ok: false });
    expect(await provider.createMessagingService(create)).toEqual({ ok: true, messagingServiceSid: mg });
    expect(await provider.attachNumberToService(target)).toMatchObject({ ok: false });
    expect(await provider.attachNumberToService(target)).toEqual({ ok: true });
  });
});

describe("lookupResourcesByClaim", () => {
  const claimKey = `hone-sms-${"c".repeat(32)}`;
  const tag = `hone-sms-claim:${claimKey}`;
  const noNumbers = { status: 200, json: { incoming_phone_numbers: [], next_page_uri: null } };
  it("follows pagination and finds a service on a later page", async () => {
    stubFetch([
      noNumbers,
      {
        status: 200,
        json: {
          services: [{ sid: MG("1"), friendly_name: "someone else", account_sid: "ACtest" }],
          meta: { next_page_url: "https://messaging.twilio.com/v1/Services?Page=1" },
        },
      },
      {
        status: 200,
        json: {
          services: [{ sid: MG("2"), friendly_name: tag, account_sid: "ACtest" }],
          meta: { next_page_url: null },
        },
      },
    ]);
    const provider = await adapter();
    const res = await provider.lookupResourcesByClaim(claimKey);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.found.messagingServiceSid).toBe(MG("2"));
  });
  it("FAILS CLOSED on malformed pagination metadata rather than calling it the end", async () => {
    stubFetch([
      noNumbers,
      { status: 200, json: { services: [] } },
    ]);
    const provider = await adapter();
    const res = await provider.lookupResourcesByClaim(claimKey);
    expect(res).toMatchObject({ ok: false, code: "provider_response_unparseable" });
  });
  it("FAILS CLOSED on a cursor pointing off Twilio's host", async () => {
    stubFetch([
      noNumbers,
      {
        status: 200,
        json: { services: [], meta: { next_page_url: "https://elsewhere.example/Services" } },
      },
    ]);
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
  it("never puts the Auth Token in a URL or a body", async () => {
    stubFetch([{ status: 200, json: { available_phone_numbers: [] } }]);
    const provider = await adapter();
    await provider.isNumberAvailable({ country: "CA", phoneNumber: "+14165550100" });
    for (const call of calls) {
      expect(call.url).not.toContain("sekrit");
      expect(call.body ?? "").not.toContain("sekrit");
    }
  });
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
function ownedThen(...rest: Array<{ status: number; json: unknown }>) {
  return [
    { status: 200, json: { incoming_phone_numbers: [{ sid: PN("a"), phone_number: NUMBER }] } },
    ...rest,
  ];
}
describe("lookupOwnedNumber: read-only census", () => {
  it("issues GETs only — it can never purchase, attach or move", async () => {
    stubFetch(
      ownedThen(
        { status: 200, json: { services: [{ sid: MG("b") }], meta: { next_page_url: null } } },
        { status: 200, json: {} },
      ),
    );
    await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.every((c) => c.body === null)).toBe(true);
  });
  it("IN_EXPECTED_SERVICE when the probe says the number is a member", async () => {
    stubFetch(
      ownedThen(
        { status: 200, json: { services: [{ sid: MG("b") }], meta: { next_page_url: null } } },
        { status: 200, json: {} },
      ),
    );
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association).toEqual({
      kind: "in_expected_service",
      messagingServiceSid: MG("b"),
    });
  });
  it("A MALFORMED SERVICE ENTRY FAILS THE CENSUS CLOSED", async () => {
    stubFetch(
      ownedThen({
        status: 200,
        json: { services: [{ sid: MG("b") }, { sid: "MG-not-a-sid" }], meta: { next_page_url: null } },
      }),
    );
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association).toEqual({
      kind: "unavailable",
      reason: "service_page_unparseable",
    });
  });
  it("an entry that is not an object fails closed too", async () => {
    stubFetch(
      ownedThen({
        status: 200,
        json: { services: [{ sid: MG("b") }, "not-an-object"], meta: { next_page_url: null } },
      }),
    );
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association.kind).toBe("unavailable");
  });
  it("a missing SID fails closed", async () => {
    stubFetch(
      ownedThen({
        status: 200,
        json: { services: [{ sid: MG("b") }, { friendly_name: "no sid here" }], meta: { next_page_url: null } },
      }),
    );
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association.kind).toBe("unavailable");
  });
  it("A MALFORMED ENTRY NEVER YIELDS not_associated", async () => {
    stubFetch(
      ownedThen({
        status: 200,
        json: { services: [{ sid: "garbage" }], meta: { next_page_url: null } },
      }),
    );
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association.kind).not.toBe("not_associated");
    expect(r.ok && r.facts.association.kind).toBe("unavailable");
  });
  it("a failed services page is a PROVIDER FAILURE, and never absence", async () => {
    stubFetch(ownedThen({ status: 500, json: {} }));
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe("provider_unavailable");
  });
  it("an unreadable pagination cursor is UNAVAILABLE, never absence", async () => {
    stubFetch(
      ownedThen({ status: 200, json: { services: [], meta: { next_page_url: 12345 } } }),
    );
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association).toEqual({
      kind: "unavailable",
      reason: "service_pagination_unreadable",
    });
  });
  it("NOT_ASSOCIATED only after a complete, fully-readable census", async () => {
    stubFetch(
      ownedThen(
        { status: 200, json: { services: [{ sid: MG("b") }], meta: { next_page_url: null } } },
        { status: 404, json: {} },
      ),
    );
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association).toEqual({ kind: "not_associated" });
  });
  it("a number this account does not own reports no SID", async () => {
    stubFetch([{ status: 200, json: { incoming_phone_numbers: [] } }]);
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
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
describe("sendProvisioningTest: naming the sender on the wire (WILLOW ADOPTION)", () => {
  it("sends BOTH MessagingServiceSid and From when a sender is named", async () => {
    stubFetch([{ status: 201, json: { sid: "SM1", from: NUMBER } }]);
    await (await adapter()).sendProvisioningTest({
      messagingServiceSid: MG("b"),
      to: "+14165559999",
      body: "test",
      fromPhoneNumber: NUMBER,
    });
    const body = new URLSearchParams(calls[0].body ?? "");
    expect(body.get("MessagingServiceSid")).toBe(MG("b"));
    expect(body.get("From")).toBe(NUMBER);
    expect(body.get("To")).toBe("+14165559999");
    expect(calls[0].method).toBe("POST");
  });
  it("OMITS From entirely when no sender is named — the purchase path", async () => {
    stubFetch([{ status: 201, json: { sid: "SM1", from: NUMBER } }]);
    await (await adapter()).sendProvisioningTest({
      messagingServiceSid: MG("b"),
      to: "+14165559999",
      body: "test",
    });
    const body = new URLSearchParams(calls[0].body ?? "");
    expect(body.has("From")).toBe(false);
    expect(body.get("MessagingServiceSid")).toBe(MG("b"));
  });
  it("a provider rejection of the named From surfaces as a failure", async () => {
    stubFetch([{ status: 400, json: { code: 21606, message: "From not in pool" } }]);
    const r = await (await adapter()).sendProvisioningTest({
      messagingServiceSid: MG("b"),
      to: "+14165559999",
      body: "test",
      fromPhoneNumber: NUMBER,
    });
    expect(r.ok).toBe(false);
  });
});
describe("sendProvisioningTest: the reported sender is secondary", () => {
  it("returns the sender Twilio reports, so exact-number proof needs no second send", async () => {
    stubFetch([{ status: 201, json: { sid: "SM1", from: NUMBER } }]);
    const r = await (await adapter()).sendProvisioningTest({
      messagingServiceSid: MG("b"),
      to: "+14165559999",
      body: "test",
    });
    expect(r.ok && r.sentFrom).toBe(NUMBER);
    expect(calls).toHaveLength(1);
  });
  it("reports a DIFFERENT pool sender truthfully rather than echoing the request", async () => {
    stubFetch([{ status: 201, json: { sid: "SM1", from: "+14165550777" } }]);
    const r = await (await adapter()).sendProvisioningTest({
      messagingServiceSid: MG("b"),
      to: "+14165559999",
      body: "test",
    });
    expect(r.ok && r.sentFrom).toBe("+14165550777");
  });
  it("an absent or unparseable sender is null, never invented", async () => {
    for (const from of [undefined, null, "", "not-a-number", 42]) {
      stubFetch([{ status: 201, json: { sid: "SM1", from } }]);
      const r = await (await adapter()).sendProvisioningTest({
        messagingServiceSid: MG("b"),
        to: "+14165559999",
        body: "test",
      });
      expect(r.ok && r.sentFrom, String(from)).toBeNull();
    }
  });
});
describe("lookupOwnedNumber: provider failures keep their classification", () => {
  const ownedOk = { status: 200, json: { incoming_phone_numbers: [{ sid: PN("a"), phone_number: NUMBER }] } };
  for (const status of [401, 403] as const) {
    it(`service-list ${status} -> provider_unauthorized, NON-retryable`, async () => {
      stubFetch([ownedOk, { status, json: {} }]);
      const r = await (await adapter()).lookupOwnedNumber({
        phoneNumber: NUMBER,
        expectedMessagingServiceSid: MG("b"),
      });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.code).toBe("provider_unauthorized");
      expect(!r.ok && r.retryable).toBe(false);
    });
    it(`membership-probe ${status} -> provider_unauthorized, NON-retryable`, async () => {
      stubFetch([
        ownedOk,
        { status: 200, json: { services: [{ sid: MG("b") }], meta: { next_page_url: null } } },
        { status, json: {} },
      ]);
      const r = await (await adapter()).lookupOwnedNumber({
        phoneNumber: NUMBER,
        expectedMessagingServiceSid: MG("b"),
      });
      expect(r.ok).toBe(false);
      expect(!r.ok && r.code).toBe("provider_unauthorized");
      expect(!r.ok && r.retryable).toBe(false);
    });
  }
  it("service-list 500 keeps its transport classification (retryable)", async () => {
    stubFetch([ownedOk, { status: 500, json: {} }]);
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe("provider_unavailable");
    expect(!r.ok && r.retryable).toBe(true);
  });
  it("service-list 429 stays rate-limited, not an incomplete census", async () => {
    stubFetch([ownedOk, { status: 429, json: {} }]);
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(!r.ok && r.code).toBe("provider_rate_limited");
  });
  it("a 404 membership probe still means 'not in this service'", async () => {
    stubFetch([
      ownedOk,
      { status: 200, json: { services: [{ sid: MG("b") }], meta: { next_page_url: null } } },
      { status: 404, json: {} },
    ]);
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association).toEqual({ kind: "not_associated" });
  });
  it("a SUCCESSFUL but incomplete census is still unavailable", async () => {
    stubFetch([ownedOk, { status: 200, json: { services: [], meta: { next_page_url: 7 } } }]);
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association).toEqual({
      kind: "unavailable",
      reason: "service_pagination_unreadable",
    });
  });
  it("a malformed entry on a 200 page is still unavailable, not a provider error", async () => {
    stubFetch([
      ownedOk,
      { status: 200, json: { services: [{ sid: "garbage" }], meta: { next_page_url: null } } },
    ]);
    const r = await (await adapter()).lookupOwnedNumber({
      phoneNumber: NUMBER,
      expectedMessagingServiceSid: MG("b"),
    });
    expect(r.ok && r.facts.association.kind).toBe("unavailable");
  });
});
describe("sendProvisioningTest refuses a destination outside Canada and the US", () => {
  it.each(["+18765559999", "+16715559999", "+447700900123"])("%s is refused before any request", async (to) => {
    stubFetch([{ status: 201, json: { sid: "SM1", from: NUMBER } }]);
    const res = await (await adapter()).sendProvisioningTest({ messagingServiceSid: MG("b"), to, body: "test" });
    expect(res).toEqual({ ok: false, code: "provider_rejected", retryable: false });
    expect(calls).toHaveLength(0);
  });
});
