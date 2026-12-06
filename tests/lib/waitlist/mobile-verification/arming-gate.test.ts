import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FailClosedMobileVerificationProvider,
  FakeMobileVerificationProvider,
  TwilioVerifyProvider,
  fakeMobileVerificationProvider,
  liveMobileVerificationArmed,
  resolveMobileVerificationProvider,
} from "@/lib/waitlist/mobile-verification";

const KEYS = [
  "HONE_MOBILE_VERIFICATION_LIVE",
  "TWILIO_ACCOUNT_SID",
  "TWILIO_AUTH_TOKEN",
  "TWILIO_VERIFY_SERVICE_SID",
] as const;

const SAVED: Record<string, string | undefined> = {};

function set(env: Partial<Record<(typeof KEYS)[number], string>>): void {
  for (const k of KEYS) delete process.env[k];
  for (const [k, v] of Object.entries(env)) process.env[k] = v;
}

const FULLY_ARMED = {
  HONE_MOBILE_VERIFICATION_LIVE: "true",
  TWILIO_ACCOUNT_SID: "ACtest",
  TWILIO_AUTH_TOKEN: "tok",
  TWILIO_VERIFY_SERVICE_SID: "VAtest",
} as const;

beforeEach(() => {
  for (const k of KEYS) SAVED[k] = process.env[k];
});

afterEach(() => {
  for (const k of KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
});

describe("liveMobileVerificationArmed", () => {
  it("is true only with all four", () => {
    set(FULLY_ARMED);
    expect(liveMobileVerificationArmed()).toBe(true);
  });

  it("CREDENTIALS ALONE DO NOT ARM IT", () => {
    set({
      TWILIO_ACCOUNT_SID: "ACtest",
      TWILIO_AUTH_TOKEN: "tok",
      TWILIO_VERIFY_SERVICE_SID: "VAtest",
    });
    expect(liveMobileVerificationArmed()).toBe(false);
  });

  for (const missing of [
    "TWILIO_ACCOUNT_SID",
    "TWILIO_AUTH_TOKEN",
    "TWILIO_VERIFY_SERVICE_SID",
  ] as const) {
    it(`is false when ${missing} is missing, even with the flag on`, () => {
      const env: Record<string, string> = { ...FULLY_ARMED };
      delete env[missing];
      set(env);
      expect(liveMobileVerificationArmed()).toBe(false);
    });
  }

  it("requires the EXACT string 'true', not a truthy-looking one", () => {
    for (const value of ["1", "yes", "on", "TRUE", "True", " true", "true "]) {
      set({ ...FULLY_ARMED, HONE_MOBILE_VERIFICATION_LIVE: value });
      expect(liveMobileVerificationArmed(), `"${value}" must not arm`).toBe(false);
    }
  });

  it("an empty string arms nothing", () => {
    for (const k of ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_VERIFY_SERVICE_SID"] as const) {
      set({ ...FULLY_ARMED, [k]: "" });
      expect(liveMobileVerificationArmed(), `empty ${k} must not arm`).toBe(false);
    }
  });
});

describe("resolveMobileVerificationProvider", () => {
  it("resolves to the REAL adapter only when armed", () => {
    set(FULLY_ARMED);
    expect(resolveMobileVerificationProvider()).toBeInstanceOf(TwilioVerifyProvider);
  });

  it("resolves FAIL-CLOSED with nothing configured", () => {
    set({});
    expect(resolveMobileVerificationProvider()).toBeInstanceOf(
      FailClosedMobileVerificationProvider,
    );
  });

  it("resolves FAIL-CLOSED in every half-configured state", () => {
    const states: Record<string, string>[] = [
      { TWILIO_ACCOUNT_SID: "ACtest", TWILIO_AUTH_TOKEN: "tok", TWILIO_VERIFY_SERVICE_SID: "VAtest" },
      { HONE_MOBILE_VERIFICATION_LIVE: "true" },
      { HONE_MOBILE_VERIFICATION_LIVE: "true", TWILIO_VERIFY_SERVICE_SID: "VAtest" },
      { HONE_MOBILE_VERIFICATION_LIVE: "true", TWILIO_ACCOUNT_SID: "ACtest", TWILIO_AUTH_TOKEN: "tok" },
    ];
    for (const state of states) {
      set(state);
      expect(
        resolveMobileVerificationProvider(),
        `armed for ${JSON.stringify(state)}`,
      ).toBeInstanceOf(FailClosedMobileVerificationProvider);
    }
  });

  it("NEVER resolves to the fake, in any state", () => {
    for (const state of [{}, FULLY_ARMED as Record<string, string>, { HONE_MOBILE_VERIFICATION_LIVE: "true" }]) {
      set(state);
      expect(resolveMobileVerificationProvider()).not.toBeInstanceOf(
        FakeMobileVerificationProvider,
      );
    }
    expect(fakeMobileVerificationProvider()).toBeInstanceOf(FakeMobileVerificationProvider);
  });

  it("re-reads the environment on every call, so nothing caches an armed answer", () => {
    set(FULLY_ARMED);
    expect(resolveMobileVerificationProvider()).toBeInstanceOf(TwilioVerifyProvider);
    delete process.env.HONE_MOBILE_VERIFICATION_LIVE;
    expect(resolveMobileVerificationProvider()).toBeInstanceOf(
      FailClosedMobileVerificationProvider,
    );
  });

  it("the UNARMED provider proves nothing, end to end", async () => {
    set({});
    const p = resolveMobileVerificationProvider();
    expect(await p.start({ e164: "+15555550123" })).toBe("unavailable");
    expect(await p.check({ e164: "+15555550123" }, "000000")).toBe("unavailable");
  });
});

describe("THE ADAPTER ENFORCES THE FLAG ITSELF (P1 at b6cecbb0)", () => {

  function watchFetch(): string[] {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string | URL) => {
        calls.push(String(u));
        return { status: 201, json: async () => ({ status: "pending" }) } as unknown as Response;
      }),
    );
    return calls;
  }

  it("a DIRECTLY CONSTRUCTED adapter sends nothing while the flag is unset", async () => {
    set({
      TWILIO_ACCOUNT_SID: "ACx",
      TWILIO_AUTH_TOKEN: "tok",
      TWILIO_VERIFY_SERVICE_SID: "VAx",
    });
    const calls = watchFetch();
    const provider = new TwilioVerifyProvider();
    expect(await provider.start({ e164: "+15555550123" })).toBe("unavailable");
    expect(await provider.check({ e164: "+15555550123" }, "123456")).toBe("unavailable");
    vi.unstubAllGlobals();
    expect(calls, "an unarmed adapter reached the network").toEqual([]);
  });

  it("an instance HELD ACROSS A process.env CHANGE goes inert on its next call", async () => {
    set(FULLY_ARMED);
    const held = resolveMobileVerificationProvider();
    expect(held).toBeInstanceOf(TwilioVerifyProvider);
    delete process.env.HONE_MOBILE_VERIFICATION_LIVE;
    const calls = watchFetch();
    expect(await held.start({ e164: "+15555550123" })).toBe("unavailable");
    vi.unstubAllGlobals();
    expect(calls, "a held provider ignored the rollback").toEqual([]);
  });

  it("the resolver and the adapter read ONE predicate, so they cannot disagree", async () => {
    for (const missing of [
      "HONE_MOBILE_VERIFICATION_LIVE",
      "TWILIO_ACCOUNT_SID",
      "TWILIO_AUTH_TOKEN",
      "TWILIO_VERIFY_SERVICE_SID",
    ] as const) {
      const env: Record<string, string> = { ...FULLY_ARMED };
      delete env[missing];
      set(env);
      expect(resolveMobileVerificationProvider(), `resolver armed without ${missing}`).toBeInstanceOf(
        FailClosedMobileVerificationProvider,
      );
      const calls = watchFetch();
      expect(
        await new TwilioVerifyProvider().start({ e164: "+15555550123" }),
        `adapter acted without ${missing}`,
      ).toBe("unavailable");
      vi.unstubAllGlobals();
      expect(calls, `adapter called out without ${missing}`).toEqual([]);
    }
  });
});
