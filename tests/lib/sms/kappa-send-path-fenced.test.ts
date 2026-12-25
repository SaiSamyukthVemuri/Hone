import { afterEach, describe, expect, it, vi } from "vitest";
import { LEGACY } from "@/tests/fixtures/twilio-accounts";
import { outboundSmsDeliveryAuthorized, sendSmsSafely } from "@/lib/sms/twilio";

const ARMED = {
  VERCEL_ENV: "production",
  HONE_SMS_NON_PRODUCTION_SENDS: "allow",
  TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000000",
  TWILIO_AUTH_TOKEN: "synthetic-token",
  TWILIO_FROM_NUMBER: "+15555550100",
  TWILIO_MESSAGING_SERVICE_SID: "MG00000000000000000000000000000000",
};

function armEnv(kappa: string) {
  for (const [k, v] of Object.entries(ARMED)) vi.stubEnv(k, v);
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", kappa);
}

function providerSpy() {
  const spy = vi.fn(async () =>
    new Response(JSON.stringify({ sid: "SM" + "0".repeat(32), status: "queued" }), {
      status: 201,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

const SENDERS = [
  { messagingServiceSid: "MG00000000000000000000000000000000", from: null },
  { messagingServiceSid: null, from: "+15555550100" },
  { messagingServiceSid: "MG00000000000000000000000000000000", from: "+15555550100" },
];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Kappa owner acceptance: the caller-supplied sender path never reaches the provider", () => {
  it.each(SENDERS)("refuses before any provider call (service %s, from %s)", async (sender) => {
    armEnv("true");
    const fetchSpy = providerSpy();
    const result = await sendSmsSafely({
      to: "+14165550123",
      body: "synthetic",
      account: LEGACY,
      ...sender,
      destinations: new Set(["CA", "US"] as const),
    });
    expect(result).toMatchObject({ ok: false, error: "sms_fenced_non_production", attempt: "none" });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(outboundSmsDeliveryAuthorized(process.env)).toBe(false);
  });

  it("negative control: with Kappa off and the same armed env, the provider IS called", async () => {
    armEnv("");
    const fetchSpy = providerSpy();
    await sendSmsSafely({
      to: "+14165550123",
      body: "synthetic",
      account: LEGACY,
      ...SENDERS[0],
      destinations: new Set(["CA", "US"] as const),
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(outboundSmsDeliveryAuthorized(process.env)).toBe(true);
  });
});
