import { replayPair } from "../../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  lookup: vi.fn(),
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  linkLimit: vi.fn(),
  codeLimit: vi.fn(),
  redirect: vi.fn(),
  jar: new Map<string, string>(),
  setCookie: vi.fn(),
  after: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("@/lib/auth/pending-invitation-lookup", () => ({ findPendingInvitationId: h.lookup }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signInWithOtp: h.signInWithOtp, verifyOtp: h.verifyOtp } }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.test" }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name) } : undefined),
    set: (name: string, value: string, options: unknown) => {
      h.setCookie(name, value, options);
      h.jar.set(name, value);
    },
    delete: (name: string) => h.jar.delete(name),
  }),
  headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }),
}));
vi.mock("next/server", () => ({ after: h.after }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: h.alert }));
vi.mock("@/lib/auth/post-sign-in", () => ({
  resolvePostSignInDestination: async () => ({ dest: "/dashboard", clearSelection: false }),
  sameOriginDestination: (dest: string, base: string) => new URL(dest, base),
}));
vi.mock("@/lib/rate-limit/public", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit/public")>()),
  limitPractitionerSignInLink: h.linkLimit,
  limitPractitionerSignInCode: h.codeLimit,
}));
import { requestPractitionerMagicLinkAction, verifyLoginCodeAction } from "@/app/(auth)/login/actions";
import { RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";
import { SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie } from "@/lib/auth/sign-in-browser";
import {
  PROVIDER_EMAIL_CAP_ALERT_EVENT,
  PROVIDER_EMAIL_LIMIT_EVENT,
  PROVIDER_REQUEST_RATE_ALERT_EVENT,
  resetProviderEmailCapAlertThrottle,
} from "@/lib/auth/provider-email-limit";

const SECRET = "test-secret-for-sign-in-browser-cookie-0123456789";
const APPOINTMENT_SECRET = "test-appointment-signing-secret-0123456789abcdef";
const SIGNED_IN_USER = { id: "11111111-2222-4333-8444-555555555555", email: "jane.doe@example.com" };

function loggedEvents(spy: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
  return spy.mock.calls.flatMap((c) => {
    try {
      return [JSON.parse(String(c[0])) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  h.lookup.mockResolvedValue({ id: null, failed: false });
  h.signInWithOtp.mockResolvedValue({ error: null });
  h.verifyOtp.mockResolvedValue({ data: { user: null }, error: { message: "Token has expired or is invalid" } });
  h.linkLimit.mockResolvedValue({ allowed: true });
  h.codeLimit.mockResolvedValue({ allowed: true });
  h.jar.clear();
  h.alert.mockResolvedValue(undefined);
  vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", APPOINTMENT_SECRET);
  resetProviderEmailCapAlertThrottle();
});

describe("a normal practitioner sign-in", () => {
  beforeEach(() => vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "true"));

  it("requests a link, then the code signs in and marks this browser for the address", async () => {
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toEqual({ ok: true });
    expect(h.signInWithOtp).toHaveBeenCalledTimes(1);
    h.verifyOtp.mockResolvedValue({ data: { user: SIGNED_IN_USER }, error: null });
    await verifyLoginCodeAction("jane.doe@example.com", "12345678");
    expect(h.redirect).toHaveBeenCalledWith("/dashboard");
    const [name, value, options] = h.setCookie.mock.calls[0] as [string, string, Record<string, unknown>];
    expect(name).toBe(SIGN_IN_BROWSER_COOKIE);
    expect(value).not.toMatch(/jane|example/i);
    expect(options).toMatchObject({ httpOnly: true, sameSite: "lax", secure: true, path: "/" });
  });

  it("the next link request from that browser uses the browser's own bucket", async () => {
    h.verifyOtp.mockResolvedValue({ data: { user: SIGNED_IN_USER }, error: null });
    await verifyLoginCodeAction("jane.doe@example.com", "12345678");
    await requestPractitionerMagicLinkAction("jane.doe@example.com");
    expect((h.linkLimit.mock.calls[0][0] as { browserId: string | null }).browserId).toMatch(/^[A-Za-z0-9_-]{22}$/);
    await requestPractitionerMagicLinkAction("someone.else@example.com");
    expect((h.linkLimit.mock.calls[1][0] as { browserId: string | null }).browserId).toBeNull();
  });

  it("a failed code sets no browser cookie", async () => {
    await verifyLoginCodeAction("jane.doe@example.com", "12345678");
    expect(h.setCookie).not.toHaveBeenCalled();
  });

  it("without the cookie secret, sign-in still works, no cookie is set and every browser is unsigned", async () => {
    const earned = issueSignInBrowserCookie("jane.doe@example.com", { secure: true })!.value;
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", "");
    vi.spyOn(console, "warn").mockImplementation(() => {});
    h.jar.set(SIGN_IN_BROWSER_COOKIE, earned);
    await requestPractitionerMagicLinkAction("jane.doe@example.com");
    expect((h.linkLimit.mock.calls[0][0] as { browserId: string | null }).browserId).toBeNull();
    h.verifyOtp.mockResolvedValue({ data: { user: SIGNED_IN_USER }, error: null });
    await verifyLoginCodeAction("jane.doe@example.com", "12345678");
    expect((h.codeLimit.mock.calls[0][0] as { browserId: string | null }).browserId).toBeNull();
    expect(h.redirect).toHaveBeenCalledWith("/dashboard");
    expect(h.setCookie).not.toHaveBeenCalled();
  });

  it("a cookie secret equal to the appointment signing secret is refused: no cookie is issued or honoured, sign-in still works", async () => {
    const earned = issueSignInBrowserCookie("jane.doe@example.com", { secure: true })!.value;
    vi.stubEnv("APPOINTMENT_SIGNING_SECRET", SECRET);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(issueSignInBrowserCookie("jane.doe@example.com", { secure: true })).toBeNull();
    h.jar.set(SIGN_IN_BROWSER_COOKIE, earned);
    await requestPractitionerMagicLinkAction("jane.doe@example.com");
    expect((h.linkLimit.mock.calls[0][0] as { browserId: string | null }).browserId).toBeNull();
    h.verifyOtp.mockResolvedValue({ data: { user: SIGNED_IN_USER }, error: null });
    await verifyLoginCodeAction("jane.doe@example.com", "12345678");
    expect((h.codeLimit.mock.calls[0][0] as { browserId: string | null }).browserId).toBeNull();
    expect(h.redirect).toHaveBeenCalledWith("/dashboard");
    expect(h.setCookie).not.toHaveBeenCalled();
  });

  it("a browser cookie earned on another address is not passed to the limiter", async () => {
    h.jar.set(SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie("someone.else@example.com", { secure: true })!.value);
    await requestPractitionerMagicLinkAction("jane.doe@example.com");
    expect((h.linkLimit.mock.calls[0][0] as { browserId: string | null }).browserId).toBeNull();
  });
});

describe("practitioner sign-in link: rate limited per visitor and per address", () => {
  it("checks the limit with the request headers and the normalised address before any lookup or send", async () => {
    await requestPractitionerMagicLinkAction("  Jane.Doe@Example.com ");
    expect(h.linkLimit).toHaveBeenCalledTimes(1);
    const args = h.linkLimit.mock.calls[0][0] as { headers: Headers; email: string };
    expect(args.email).toBe("jane.doe@example.com");
    expect(args.headers.get("x-real-ip")).toBe("203.0.113.9");
  });

  it("a refused request sends nothing and reads nothing", async () => {
    h.linkLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toEqual({ ok: false, error: RATE_LIMIT_MESSAGE });
    expect(h.lookup).not.toHaveBeenCalled();
    expect(h.signInWithOtp).not.toHaveBeenCalled();
  });

  it("an invalid address is refused before the limiter is charged", async () => {
    await requestPractitionerMagicLinkAction("not-an-email");
    expect(h.linkLimit).not.toHaveBeenCalled();
  });
});

describe("practitioner sign-in link: the answer does not reveal whether an account exists", () => {
  it.each([
    { message: "For security purposes, you can only request this after 60 seconds.", status: 429, code: "over_email_send_rate_limit" },
    { message: "Email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" },
    { message: "Too many requests", status: 429 },
  ])("the provider's resend limit for an existing account reads the same as an unknown address ($message)", async (error) => {
    h.signInWithOtp.mockResolvedValue({ error });
    const known = await requestPractitionerMagicLinkAction("jane.doe@example.com");
    h.signInWithOtp.mockResolvedValue({ error: { message: "Signups not allowed for otp", status: 422 } });
    const unknown = await requestPractitionerMagicLinkAction("nobody@example.com");
    expect(known).toEqual(unknown);
    expect(known).toEqual({ ok: true });
  });

  it("a refusal by the limiter is the same answer whichever bucket refused and whether or not the account exists", async () => {
    h.linkLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });
    h.jar.set(SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie("jane.doe@example.com", { secure: true })!.value);
    const viaBrowser = await requestPractitionerMagicLinkAction("jane.doe@example.com");
    const viaNetwork = await requestPractitionerMagicLinkAction("nobody@example.com");
    expect(viaBrowser).toEqual(viaNetwork);
  });

  it("a configuration failure still says the link could not be sent", async () => {
    h.signInWithOtp.mockResolvedValue({ error: { message: "Error sending magic link email", status: 500 } });
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toMatchObject({ ok: false });
  });
});

describe("practitioner sign-in link and the bot check", () => {
  it("while the check is off, sign-in works as before and names no token", async () => {
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toEqual({ ok: true });
    expect(JSON.stringify(h.signInWithOtp.mock.calls)).not.toContain("captchaToken");
  });

  it("a token from the page goes to Supabase", async () => {
    await requestPractitionerMagicLinkAction("jane.doe@example.com", "tok");
    expect(h.signInWithOtp).toHaveBeenCalledWith(expect.objectContaining({ options: expect.objectContaining({ captchaToken: "tok" }) }));
  });

  it("a refused token says so, the same for every address, without an alert", async () => {
    h.signInWithOtp.mockResolvedValue({ error: { message: "captcha protection: request disallowed", status: 400, code: "captcha_failed" } });
    const answer = await requestPractitionerMagicLinkAction("jane.doe@example.com", "old");
    expect(answer).toEqual({ ok: false, error: expect.stringContaining("Reload the page") });
    expect(await requestPractitionerMagicLinkAction("nobody@example.com", "old")).toEqual(answer);
    expect(h.after).not.toHaveBeenCalled();
  });
});

describe("practitioner sign-in link: a mail server that refuses", () => {
  it("raises one critical alert without the address", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({ error: { message: "Error sending magic link email", status: 500 } });
    await requestPractitionerMagicLinkAction("jane.doe@example.com");
    await requestPractitionerMagicLinkAction("jane.doe@example.com");
    expect(h.after).toHaveBeenCalledTimes(1);
    await (h.after.mock.calls[0][0] as () => Promise<void>)();
    expect(h.alert).toHaveBeenCalledWith(expect.objectContaining({ severity: "critical", event: "auth_email_not_sent", route: "/login" }));
    expect(JSON.stringify([h.alert.mock.calls, error.mock.calls])).not.toContain("example.com");
    error.mockRestore();
  });
});

describe("practitioner sign-in link: provider email limits are visible to operators", () => {
  it("the per-address resend cooldown answers uniformly and logs a structured warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({
      error: { message: "For security purposes, you can only request this after 42 seconds.", status: 429, code: "over_email_send_rate_limit" },
    });
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toEqual({ ok: true });
    const events = loggedEvents(warn).filter((e) => e.event === PROVIDER_EMAIL_LIMIT_EVENT);
    expect(events).toEqual([expect.objectContaining({ kind: "address_cooldown", status: 429, code: "over_email_send_rate_limit" })]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("jane");
    expect(h.after).not.toHaveBeenCalled();
  });

  it("the project email cap answers uniformly, logs an error and raises one ops alert after the response", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({ error: { message: "Email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" } });
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toEqual({ ok: true });
    expect(loggedEvents(error).filter((e) => e.event === PROVIDER_EMAIL_LIMIT_EVENT)).toEqual([
      expect.objectContaining({ kind: "project_email_cap" }),
    ]);
    expect(h.alert).not.toHaveBeenCalled();
    expect(h.after).toHaveBeenCalledTimes(1);
    await (h.after.mock.calls[0][0] as () => Promise<void>)();
    expect(h.alert).toHaveBeenCalledWith(expect.objectContaining({ event: PROVIDER_EMAIL_CAP_ALERT_EVENT, severity: "warning", route: "/login" }));
    expect(JSON.stringify(h.alert.mock.calls)).not.toContain("jane");
  });

  it("repeated cap refusals raise one alert per interval, not one per request", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({ error: { message: "Email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" } });
    for (let i = 0; i < 5; i++) await requestPractitionerMagicLinkAction(`p${i}@example.com`);
    expect(h.after).toHaveBeenCalledTimes(1);
  });

  it("the provider request-rate limit is labelled as such, never as the email cap, and raises its own alert", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({ error: { message: "Request rate limit reached", status: 429, code: "over_request_rate_limit" } });
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toEqual({ ok: true });
    expect(loggedEvents(error).filter((e) => e.event === PROVIDER_EMAIL_LIMIT_EVENT)).toEqual([
      expect.objectContaining({ kind: "provider_request_rate", code: "over_request_rate_limit" }),
    ]);
    expect(h.after).toHaveBeenCalledTimes(1);
    await (h.after.mock.calls[0][0] as () => Promise<void>)();
    expect(h.alert).toHaveBeenCalledTimes(1);
    const alert = h.alert.mock.calls[0][0] as { event: string; message: string };
    expect(alert.event).toBe(PROVIDER_REQUEST_RATE_ALERT_EVENT);
    expect(alert.event).not.toBe(PROVIDER_EMAIL_CAP_ALERT_EVENT);
    expect(alert.message).toMatch(/request rate limit/i);
    expect(alert.message).not.toMatch(/email limit/i);
    expect(JSON.stringify(h.alert.mock.calls)).not.toContain("jane");
  });

  it("the email-sending cap keeps the cap alert, and its text names the email limit", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({ error: { message: "Email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" } });
    await requestPractitionerMagicLinkAction("jane.doe@example.com");
    await (h.after.mock.calls[0][0] as () => Promise<void>)();
    const alert = h.alert.mock.calls[0][0] as { event: string; message: string };
    expect(alert.event).toBe(PROVIDER_EMAIL_CAP_ALERT_EVENT);
    expect(alert.message).toMatch(/email limit/i);
    expect(alert.message).not.toMatch(/request rate/i);
  });

  it("a request-rate refusal does not hold back an email-cap alert in the same interval", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({ error: { message: "Request rate limit reached", status: 429, code: "over_request_rate_limit" } });
    await requestPractitionerMagicLinkAction("p1@example.com");
    h.signInWithOtp.mockResolvedValue({ error: { message: "Email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" } });
    await requestPractitionerMagicLinkAction("p2@example.com");
    expect(h.after).toHaveBeenCalledTimes(2);
    for (const call of h.after.mock.calls) await (call[0] as () => Promise<void>)();
    expect(h.alert.mock.calls.map((c) => (c[0] as { event: string }).event)).toEqual([
      PROVIDER_REQUEST_RATE_ALERT_EVENT,
      PROVIDER_EMAIL_CAP_ALERT_EVENT,
    ]);
  });

  it("an unknown address raises no provider-limit event", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    h.signInWithOtp.mockResolvedValue({ error: { message: "Signups not allowed for otp", status: 422 } });
    await requestPractitionerMagicLinkAction("nobody@example.com");
    expect([...loggedEvents(warn), ...loggedEvents(error)].some((e) => e.event === PROVIDER_EMAIL_LIMIT_EVENT)).toBe(false);
  });
});

describe("sign-in code: guesses are limited per address, whatever the visitor's address", () => {
  beforeEach(() => vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "true"));

  it("checks the limit with the normalised address before the code is verified", async () => {
    await verifyLoginCodeAction(" Jane.Doe@Example.com ", "12345678");
    expect(h.codeLimit).toHaveBeenCalledTimes(1);
    expect((h.codeLimit.mock.calls[0][0] as { email: string }).email).toBe("jane.doe@example.com");
    expect(h.verifyOtp).toHaveBeenCalledTimes(1);
  });

  it("a refused guess never reaches the provider and gets the same generic answer", async () => {
    h.codeLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 600 });
    expect(await verifyLoginCodeAction("jane.doe@example.com", "12345678")).toEqual({ ok: false, error: LOGIN_CODE_FAILED_MESSAGE });
    expect(h.verifyOtp).not.toHaveBeenCalled();
  });

  it("a malformed code is refused before the limiter is charged", async () => {
    await verifyLoginCodeAction("jane.doe@example.com", "12ab");
    expect(h.codeLimit).not.toHaveBeenCalled();
  });
});

it("[seed 7003] two link requests competing for the last allowed send return one delivery and a cooldown", async () => {
  h.linkLimit.mockResolvedValueOnce({ allowed: true }).mockResolvedValueOnce({ allowed: false, retryAfterSeconds: 60 });
  const result = await replayPair(() => requestPractitionerMagicLinkAction("jane.doe@example.com"));
  expect(result).toContainEqual({ ok: true });
  expect(result).toContainEqual({ ok: false, error: RATE_LIMIT_MESSAGE });
  expect(h.signInWithOtp).toHaveBeenCalledTimes(1);
});
