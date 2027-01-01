import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { getOnly, runSenderPreflight } from "../../scripts/sms-sender-preflight.mjs";

// Fakes only: no request ever leaves the process, and nothing is ever sent.
const SID = `AC${"1".repeat(32)}`;
const SERVICE = `MG${"2".repeat(32)}`;
const FROM = "+16045550142";
const ENV = { TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: "synthetic-token", TWILIO_MESSAGING_SERVICE_SID: SERVICE, TWILIO_FROM_NUMBER: FROM };
const FIRST = `https://messaging.twilio.com/v1/Services/${SERVICE}/PhoneNumbers?PageSize=50`;
const SECOND = `${FIRST}&Page=1&PageToken=PT1`;

type Call = { url: string; method: string; auth: string | null };
function fakeTwilio(pages: Record<string, { phone_numbers: Array<{ phone_number: string }>; next?: string | null } | number>) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: { method?: string; headers?: Record<string, string> } = {}) => {
    calls.push({ url, method: init.method ?? "GET", auth: init.headers?.Authorization ?? null });
    const page = pages[url];
    if (page === undefined || typeof page === "number") return new Response("{}", { status: typeof page === "number" ? page : 404 });
    return new Response(JSON.stringify({ phone_numbers: page.phone_numbers, meta: { next_page_url: page.next ?? null } }), { status: 200 });
  };
  return { fetch, calls };
}
const numbers = (...n: string[]) => n.map((phone_number) => ({ phone_number }));
const SECRETS = /synthetic-token|AC1111|MG2222|\+1604|604555/;

describe("sms-sender-preflight: is TWILIO_FROM_NUMBER one of the Messaging Service's numbers (GET only)", () => {
  it("PASSES when the From is on the service, following every page, and prints only the result and the last 4 digits", async () => {
    const t = fakeTwilio({ [FIRST]: { phone_numbers: numbers("+16045550101"), next: SECOND }, [SECOND]: { phone_numbers: numbers(FROM) } });
    const out = await runSenderPreflight(ENV, t.fetch);
    expect(out).toEqual({ ok: true, line: "PASS sms-sender-preflight: the From ending 0142 is one of the Messaging Service's numbers." });
    expect(t.calls.map((c) => [c.url, c.method])).toEqual([[FIRST, "GET"], [SECOND, "GET"]]);
    expect(t.calls[0].auth).toBe(`Basic ${Buffer.from(`${SID}:synthetic-token`).toString("base64")}`);
    expect(out.line).not.toMatch(SECRETS);
  });

  it("FAILS when the From is not on the service", async () => {
    const t = fakeTwilio({ [FIRST]: { phone_numbers: numbers("+16045550101", "+16045550102") } });
    expect(await runSenderPreflight(ENV, t.fetch)).toEqual({ ok: false, line: "FAIL sms-sender-preflight: the From ending 0142 is not one of the Messaging Service's numbers." });
  });

  it("FAILS, without echoing anything Twilio said, when the list cannot be read", async () => {
    const t = fakeTwilio({ [FIRST]: 401 });
    expect(await runSenderPreflight(ENV, t.fetch)).toEqual({ ok: false, line: "FAIL sms-sender-preflight: the From ending 0142 could not be checked (the Messaging Service's numbers were unreadable)." });
  });

  it("FAILS before any request when the From is not a literal +1 E.164 number", async () => {
    const t = fakeTwilio({});
    const out = await runSenderPreflight({ ...ENV, TWILIO_FROM_NUMBER: "604-555-0142" }, t.fetch);
    expect(out).toEqual({ ok: false, line: "FAIL sms-sender-preflight: the From ending 0142 is not a literal +1 E.164 number." });
    expect(t.calls).toEqual([]);
  });

  it("refuses a next page on any host but messaging.twilio.com, so credentials never leave Twilio", async () => {
    const t = fakeTwilio({ [FIRST]: { phone_numbers: numbers("+16045550101"), next: "https://example.invalid/steal" } });
    expect((await runSenderPreflight(ENV, t.fetch)).ok).toBe(false);
    expect(t.calls.map((c) => c.url)).toEqual([FIRST]);
  });

  it("SKIPS (passes) when no Messaging Service is configured, with no request", async () => {
    const t = fakeTwilio({});
    const { TWILIO_MESSAGING_SERVICE_SID: _unused, ...noService } = ENV;
    void _unused;
    expect(await runSenderPreflight(noService, t.fetch)).toEqual({ ok: true, line: "SKIP sms-sender-preflight: no Messaging Service is configured." });
    expect(t.calls).toEqual([]);
  });

  it("FAILS with no request when the credentials or the service id are missing or malformed", async () => {
    const t = fakeTwilio({});
    for (const env of [{ ...ENV, TWILIO_AUTH_TOKEN: "" }, { ...ENV, TWILIO_ACCOUNT_SID: "nope" }, { ...ENV, TWILIO_MESSAGING_SERVICE_SID: "MG/../x" }]) {
      expect((await runSenderPreflight(env, t.fetch)).ok).toBe(false);
    }
    expect(t.calls).toEqual([]);
  });

  it("the request wrapper refuses every method but GET before calling fetch", async () => {
    const t = fakeTwilio({ [FIRST]: { phone_numbers: [] } });
    const get = getOnly(t.fetch);
    for (const method of ["POST", "DELETE", "PUT", "PATCH", "post"]) {
      await expect(get(FIRST, { method })).rejects.toThrow(/GET only/);
    }
    expect(t.calls).toEqual([]);
    await get(FIRST, {});
    await get(FIRST, { method: "GET" });
    expect(t.calls.map((c) => c.method)).toEqual(["GET", "GET"]);
  });
});
