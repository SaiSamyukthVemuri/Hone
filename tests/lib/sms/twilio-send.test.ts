import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
import { outboundSmsFence, sendSmsSafely } from "@/lib/sms/twilio";
const SID = `SM${"0f".repeat(16)}`;
const ENV_KEYS = [
  "VERCEL_ENV",
  "HONE_SMS_NON_PRODUCTION_SENDS",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_FROM_NUMBER",
  "TWILIO_MESSAGING_SERVICE_SID",
] as const;
const saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {};
let fetchMock: ReturnType<typeof vi.fn>;
function answer(status: number, body: unknown) {
  return Promise.resolve(
    new Response(body === undefined ? "<html>oops</html>" : JSON.stringify(body), { status }),
  );
}
beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  for (const k of ENV_KEYS) delete process.env[k];
  process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
  process.env.TWILIO_AUTH_TOKEN = "token";
  process.env.TWILIO_FROM_NUMBER = "+15550001111";
  fetchMock = vi.fn(() => answer(201, { sid: SID, status: "queued" }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});
const SERVICE = `MG${"2".repeat(32)}`;
const STUDIO_NUMBER = "+15550002222";
const send = (statusCallbackUrl?: string | null, messagingServiceSid: string = SERVICE, from: string = STUDIO_NUMBER) =>
  sendSmsSafely({ account: LEGACY, to: "+16475550123", body: "hello", statusCallbackUrl, messagingServiceSid, from, destinations: new Set(["CA", "US"] as const) });
const sentForm = () => new URLSearchParams(String(fetchMock.mock.calls[0]![1]!.body));
describe("the non-production fence", () => {
  it("a preview deployment is fenced before any request (attempt none)", async () => {
    process.env.VERCEL_ENV = "preview";
    expect(await send()).toEqual({
      ok: false,
      error: "sms_fenced_non_production",
      retryable: false,
      attempt: "none",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("the development environment is fenced too", () => {
    expect(outboundSmsFence({ VERCEL_ENV: "development" } as unknown as NodeJS.ProcessEnv)).toEqual({
      allowed: false,
      reason: "non_production_deployment",
    });
  });
  it("production sends (the control for the fence)", async () => {
    process.env.VERCEL_ENV = "production";
    expect(await send()).toEqual({ ok: true, messageSid: SID });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("an operator can deliberately allow a non-production deployment", async () => {
    process.env.VERCEL_ENV = "preview";
    process.env.HONE_SMS_NON_PRODUCTION_SENDS = "allow";
    expect((await send()).ok).toBe(true);
  });
  it("only the exact word `allow` opens the fence", () => {
    for (const v of ["true", "1", "yes", "ALLOW"]) {
      expect(
        outboundSmsFence({ VERCEL_ENV: "preview", HONE_SMS_NON_PRODUCTION_SENDS: v } as unknown as NodeJS.ProcessEnv)
          .allowed,
        v,
      ).toBe(false);
    }
  });
  it("outside Vercel nothing is fenced here", () => {
    expect(outboundSmsFence({} as unknown as NodeJS.ProcessEnv)).toEqual({ allowed: true });
  });
});
describe("configuration gaps make no request", () => {
  it("missing credentials or sender -> attempt none", async () => {
    delete process.env.TWILIO_AUTH_TOKEN;
    expect(await send()).toMatchObject({ ok: false, error: "twilio_not_configured", attempt: "none" });
    process.env.TWILIO_AUTH_TOKEN = "token";
    expect(await send(undefined, "")).toMatchObject({ ok: false, error: "twilio_missing_sender", attempt: "none" });
    expect(await send(undefined, "   ")).toMatchObject({ ok: false, error: "twilio_missing_sender", attempt: "none" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("never falls back to TWILIO_FROM_NUMBER or TWILIO_MESSAGING_SERVICE_SID", async () => {
    process.env.TWILIO_FROM_NUMBER = "+15550001111";
    process.env.TWILIO_MESSAGING_SERVICE_SID = `MG${"9".repeat(32)}`;
    expect(await sendSmsSafely({ account: LEGACY, to: "+16475550123", body: "hello", destinations: new Set(["CA", "US"] as const) } as unknown as Parameters<typeof sendSmsSafely>[0])).toMatchObject({ ok: false, error: "twilio_missing_sender", attempt: "none" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("sends through the studio's Messaging Service AND names the studio's approved number, ignoring the environment's", async () => {
    process.env.TWILIO_MESSAGING_SERVICE_SID = `MG${"9".repeat(32)}`;
    await send();
    expect(sentForm().get("MessagingServiceSid")).toBe(SERVICE);
    expect(sentForm().get("From")).toBe(STUDIO_NUMBER);
    expect(sentForm().get("From")).not.toBe(process.env.TWILIO_FROM_NUMBER);
  });
  it("a missing or malformed studio number makes no request (no pool choice, no environment number)", async () => {
    for (const from of ["", "   ", "15550002222", "+0123", "not-a-number"]) {
      expect(await send(undefined, SERVICE, from)).toMatchObject({ ok: false, error: "twilio_missing_sender", attempt: "none" });
    }
    expect(await sendSmsSafely({ account: LEGACY, to: "+16475550123", body: "hello", messagingServiceSid: SERVICE, destinations: new Set(["CA", "US"] as const) } as unknown as Parameters<typeof sendSmsSafely>[0])).toMatchObject({ ok: false, error: "twilio_missing_sender", attempt: "none" });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
describe("StatusCallback", () => {
  it("is sent when a URL is given", async () => {
    await send("https://hone.care/api/twilio/message-status?m=0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10");
    expect(sentForm().get("StatusCallback")).toBe(
      "https://hone.care/api/twilio/message-status?m=0b8f1c1e-6a52-4c0e-9f3e-2f6c3c1a7d10",
    );
  });
  it("is absent otherwise", async () => {
    await send();
    expect(sentForm().has("StatusCallback")).toBe(false);
    await send(null);
    expect(new URLSearchParams(String(fetchMock.mock.calls[1]![1]!.body)).has("StatusCallback")).toBe(false);
  });
});
describe("what the provider's answer means", () => {
  it("201 with a well-formed SID is success", async () => {
    expect(await send()).toEqual({ ok: true, messageSid: SID });
  });
  it("a success status WITHOUT a usable SID is ambiguous, not a refusal", async () => {
    fetchMock.mockImplementationOnce(() => answer(201, { sid: "SMnope" }));
    expect(await send()).toMatchObject({ ok: false, attempt: "ambiguous", retryable: false });
    fetchMock.mockImplementationOnce(() => answer(201, undefined));
    expect(await send()).toMatchObject({ ok: false, attempt: "ambiguous" });
  });
  it("a 400 is refused, with Twilio's numeric code and no retry", async () => {
    fetchMock.mockImplementationOnce(() =>
      answer(400, { code: 21211, message: "The 'To' number +16475550123 is not valid.", status: 400 }),
    );
    const r = await send();
    expect(r).toEqual({
      ok: false,
      error: "twilio_http_400",
      retryable: false,
      attempt: "refused",
      providerErrorCode: 21211,
    });
    expect(JSON.stringify(r)).not.toContain("6475550123");
  });
  it("a 429 is a refusal that may be retried", async () => {
    fetchMock.mockImplementationOnce(() => answer(429, { code: 20429 }));
    expect(await send()).toMatchObject({ attempt: "refused", retryable: true, providerErrorCode: 20429 });
  });
  it("a 5xx is ambiguous: it describes the provider, not the message", async () => {
    fetchMock.mockImplementationOnce(() => answer(503, undefined));
    expect(await send()).toMatchObject({ attempt: "ambiguous", retryable: true });
  });
  it("a timeout or a dropped connection is ambiguous", async () => {
    fetchMock.mockImplementationOnce(() =>
      Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
    );
    expect(await send()).toMatchObject({ error: "twilio_timeout", attempt: "ambiguous" });
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError("fetch failed")));
    expect(await send()).toMatchObject({ error: "twilio_network", attempt: "ambiguous" });
  });
  it("a connection that never opened carried no request: refused, and safe to retry", async () => {
    for (const code of ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]) {
      fetchMock.mockImplementationOnce(() =>
        Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code } })),
      );
      expect(await send(), code).toEqual({
        ok: false,
        error: "twilio_unreachable",
        retryable: true,
        attempt: "refused",
      });
    }
  });
  it("a connection broken MID-request stays ambiguous", async () => {
    for (const code of ["ECONNRESET", "UND_ERR_SOCKET", "EPIPE"]) {
      fetchMock.mockImplementationOnce(() =>
        Promise.reject(Object.assign(new TypeError("fetch failed"), { cause: { code } })),
      );
      expect(await send(), code).toMatchObject({ error: "twilio_network", attempt: "ambiguous" });
    }
  });
  it("a non-numeric error code is not carried", async () => {
    fetchMock.mockImplementationOnce(() => answer(400, { code: "21211" }));
    const r = (await send()) as { attempt?: string; providerErrorCode?: number };
    expect(r.attempt).toBe("refused");
    expect(r.providerErrorCode).toBeUndefined();
  });
});
describe("destinations outside Canada and the US", () => {
  it.each([
    "+447700900123",
    "+881234567890",
    "+2348012345678",
    "+18765550123",
    "+18095550123",
    "+12685550123",
    "+17875550123",
    "+16715550123",
    "+19005550123",
    "+18005550123",
    "+15555550123",
  ])("never sends to %s and records a refusal, not a retry", async (to) => {
    expect(await sendSmsSafely({ account: LEGACY, to, body: "hello", messagingServiceSid: SERVICE, from: STUDIO_NUMBER, destinations: new Set(["CA", "US"] as const) })).toEqual({
      ok: false,
      error: "sms_destination_unsupported",
      retryable: false,
      attempt: "refused",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it.each(["+16475550123", "+12125550123"])("still sends to the Canadian or US number %s", async (to) => {
    expect(await sendSmsSafely({ account: LEGACY, to, body: "hello", messagingServiceSid: SERVICE, from: STUDIO_NUMBER, destinations: new Set(["CA", "US"] as const) })).toMatchObject({ ok: true });
    expect(sentForm().get("To")).toBe(to);
  });
});
