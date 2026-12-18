import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import {
  SIGN_IN_BROWSER_SECRET_ENV,
  SIGN_IN_BROWSER_SECRET_UNUSABLE_EVENT,
  issueSignInBrowserCookie,
  resetSignInBrowserSecretWarning,
  signInBrowserId,
} from "@/lib/auth/sign-in-browser";

const COOKIE_SECRET = "cookie-secret-for-the-sign-in-browser-0123456789";
const APPOINTMENT_SECRET = "appointment-signing-secret-0123456789-abcdef";
const EMAIL = "jane.doe@example.com";

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv(SIGN_IN_BROWSER_SECRET_ENV, COOKIE_SECRET);
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", APPOINTMENT_SECRET);
  resetSignInBrowserSecretWarning();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function warnings(): Array<Record<string, unknown>> {
  return warn.mock.calls.flatMap((c) => {
    try {
      return [JSON.parse(String(c[0])) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
}

describe("the sign-in browser cookie has its own secret", () => {
  it("reads SIGNIN_BROWSER_COOKIE_SECRET", () => {
    expect(SIGN_IN_BROWSER_SECRET_ENV).toBe("SIGNIN_BROWSER_COOKIE_SECRET");
  });

  it("a distinct secret of at least 32 bytes issues a cookie that verifies", () => {
    const cookie = issueSignInBrowserCookie(EMAIL, { secure: true });
    expect(cookie).not.toBeNull();
    expect(signInBrowserId(cookie!.value, EMAIL)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(warn).not.toHaveBeenCalled();
  });

  it("the appointment signing secret alone signs nothing", () => {
    vi.stubEnv(SIGN_IN_BROWSER_SECRET_ENV, "");
    expect(issueSignInBrowserCookie(EMAIL, { secure: true })).toBeNull();
  });

  it("a secret equal to APPOINTMENT_SIGNING_SECRET is refused for issuing and for verifying", () => {
    const earned = issueSignInBrowserCookie(EMAIL, { secure: true })!.value;
    vi.stubEnv("APPOINTMENT_SIGNING_SECRET", COOKIE_SECRET);
    expect(issueSignInBrowserCookie(EMAIL, { secure: true })).toBeNull();
    expect(signInBrowserId(earned, EMAIL)).toBeNull();
    expect(warnings()).toEqual([{ event: SIGN_IN_BROWSER_SECRET_UNUSABLE_EVENT, reason: "same_as_appointment_secret" }]);
  });

  it("a missing secret is refused for issuing and for verifying", () => {
    const earned = issueSignInBrowserCookie(EMAIL, { secure: true })!.value;
    vi.stubEnv(SIGN_IN_BROWSER_SECRET_ENV, undefined);
    expect(issueSignInBrowserCookie(EMAIL, { secure: true })).toBeNull();
    expect(signInBrowserId(earned, EMAIL)).toBeNull();
    expect(warnings()).toEqual([{ event: SIGN_IN_BROWSER_SECRET_UNUSABLE_EVENT, reason: "missing" }]);
  });

  it("a secret under 32 bytes is refused", () => {
    vi.stubEnv(SIGN_IN_BROWSER_SECRET_ENV, "x".repeat(31));
    expect(issueSignInBrowserCookie(EMAIL, { secure: true })).toBeNull();
    expect(warnings()).toEqual([{ event: SIGN_IN_BROWSER_SECRET_UNUSABLE_EVENT, reason: "too_short" }]);
  });

  it("warns once per process and the warning carries no secret material", () => {
    vi.stubEnv("APPOINTMENT_SIGNING_SECRET", COOKIE_SECRET);
    issueSignInBrowserCookie(EMAIL, { secure: true });
    signInBrowserId("v1.AAAAAAAAAAAAAAAAAAAAAA.9999999999.x", EMAIL);
    issueSignInBrowserCookie(EMAIL, { secure: true });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).not.toContain(COOKIE_SECRET);
    expect(logged).not.toContain(COOKIE_SECRET.slice(0, 8));
    expect(logged).not.toMatch(/length|bytes/i);
  });
});
