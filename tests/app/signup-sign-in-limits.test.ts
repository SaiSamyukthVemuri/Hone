import { replayPair } from "../helpers/replay";
import { beforeEach, describe, expect, it, vi } from "vitest";

// AUD1878-02/03. /signup's email code and code check reuse /login's practitioner limiters (#2076), and the answer never
// says whether an address already has an account: GoTrue's "signups not allowed" and its email-send limits read as ok.

const S = vi.hoisted(() => ({
  otpError: null as null | { message: string; status?: number; code?: string },
  otpCalls: 0,
  otpArgs: [] as unknown[],
  otpErrors: [] as Array<null | { message: string; status?: number; code?: string }>,
  enforced: true,
  verifyError: null as null | { message: string },
  verifyCalls: 0, useOnce: false,
  link: { allowed: true } as { allowed: boolean; retryAfterSeconds?: number },
  code: { allowed: true } as { allowed: boolean; retryAfterSeconds?: number },
  linkArgs: [] as Array<{ email: string; browserId?: string | null; refuseWhenDown?: boolean }>,
  codeArgs: [] as Array<{ email: string; browserId?: string | null }>,
  jar: new Map<string, string>(),
  set: [] as Array<{ name: string; value: string }>,
  floodedAddress: false,
  reported: [] as string[],
  alerts: [] as Array<Record<string, unknown>>,
}));
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (work: () => unknown) => void work() }));
vi.mock("@/lib/ops/alerts", async (orig) => ({
  ...(await orig<typeof import("@/lib/ops/alerts")>()),
  recordOpsAlert: async (alert: Record<string, unknown>) => void S.alerts.push(alert),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
  cookies: async () => ({
    get: (name: string) => (S.jar.has(name) ? { name, value: S.jar.get(name) } : undefined),
    delete: (name: string) => S.jar.delete(name),
    set: (name: string, value: string) => S.set.push({ name, value }),
  }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/subscriptions/plans", async (orig) => ({
  ...(await orig<typeof import("@/lib/subscriptions/plans")>()),
  isSelfServeCheckoutEnabled: () => true,
  // #2312 admits a typed email through checkoutAllowedFor, which calls the real isSelfServeCheckoutEnabled inside
  // the module, so the gate is opened at this boundary too; the admission order is pinned in billing-acceptance-signup.
  checkoutAllowedFor: () => true,
}));
vi.mock("@/lib/supabase/invitation-destination", () => ({
  invitationDestination: async (_db: unknown, next: string) => ({ dest: next, clearSelection: false }),
}));
vi.mock("@/lib/supabase/selected-studio", () => ({ clearSelectedStudioId: async () => undefined }));
vi.mock("@/lib/rate-limit/public", async (orig) => ({
  ...(await orig<typeof import("@/lib/rate-limit/public")>()),
  limitPractitionerSignInLink: async (a: { email: string; browserId?: string | null }) => (
    S.linkArgs.push(a), S.floodedAddress && !a.browserId ? { allowed: false, retryAfterSeconds: 60 } : S.link
  ),
  limitPractitionerSignInCode: async (a: { email: string; browserId?: string | null }) => (
    S.codeArgs.push(a), S.floodedAddress && !a.browserId ? { allowed: false, retryAfterSeconds: 60 } : S.code
  ),
}));
vi.mock("@/lib/auth/provider-email-limit", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/provider-email-limit")>()),
  reportProviderEmailLimit: (_e: unknown, route: string) => (S.reported.push(route), "address_cooldown"),
}));
vi.mock("@/lib/auth/bot-check-enforced", () => ({ supabaseEnforcesBotCheck: async () => S.enforced }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      signInWithOtp: async (args: unknown) => {
        S.otpCalls += 1;
        S.otpArgs.push(args);
        return { error: S.otpErrors.length > 0 ? S.otpErrors.shift() : S.otpError };
      },
      verifyOtp: async () => {
        S.verifyCalls += 1;
        if (S.useOnce && S.verifyCalls > 1) return { data: { user: null, session: null }, error: { message: "Invalid code" } };
        return S.verifyError
          ? { data: { user: null, session: null }, error: S.verifyError }
          : { data: { user: { id: "u1", email: "owner@example.test" } }, error: null };
      },
    },
  }),
}));

beforeEach(() => {
  S.otpError = null;
  S.otpCalls = 0;
  S.otpArgs = [];
  S.otpErrors = [];
  S.enforced = true;
  S.verifyCalls = 0;
  S.verifyError = null;
  S.link = { allowed: true };
  S.code = { allowed: true };
  S.linkArgs = [];
  S.codeArgs = [];
  S.reported = [];
  S.alerts = [];
  S.jar = new Map();
  S.set = [];
  S.floodedAddress = false;
  vi.unstubAllEnvs();
});

const SECRET = "s".repeat(40);

const actions = () => import("@/app/signup/actions");

describe("/signup email code: limited like /login", () => {
  it("checks the link limiter with the normalised address before GoTrue sends anything", async () => {
    const { startOwnerSignIn } = await actions();
    await startOwnerSignIn("solo", "  Owner@Example.TEST ");
    expect(S.linkArgs).toEqual([expect.objectContaining({ email: "owner@example.test" })]);
    expect(S.otpCalls).toBe(1);
  });

  it.each(["solo", "signin"])("refuses (%s) when the limiter says no, and sends nothing", async (plan) => {
    S.link = { allowed: false, retryAfterSeconds: 60 };
    const { startOwnerSignIn } = await actions();
    const { RATE_LIMIT_MESSAGE } = await import("@/lib/rate-limit/public");
    expect(await startOwnerSignIn(plan, "owner@example.test")).toEqual({ ok: false, error: RATE_LIMIT_MESSAGE });
    expect(S.otpCalls).toBe(0);
  });

  it.each([
    ["a new address, real public sales", "solo", "sk_live_x", true],
    ["a new address, a restricted live key", "solo", "rk_live_x", true],
    ["an existing account signing in", "signin", "sk_live_x", false],
    ["a rehearsal with a test key", "solo", "sk_test_x", false],
  ])("%s asks for the right answer while the limiter is down", async (_label, plan, key, refuseWhenDown) => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", key);
    const { startOwnerSignIn } = await actions();
    await startOwnerSignIn(plan, "owner@example.test");
    expect(S.linkArgs).toEqual([expect.objectContaining({ refuseWhenDown })]);
  });

  it("does not limit the Google path, which sends no email", async () => {
    const { startOwnerSignIn } = await actions();
    await startOwnerSignIn("solo").catch(() => undefined);
    expect(S.linkArgs).toEqual([]);
  });
});

describe("/signup email code: a new buyer during real public sales needs the bot check", () => {
  const live = () => vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "rk_live_x");

  it("without a token nothing is sent, and the page says what to do", async () => {
    live();
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("solo", "buyer@example.test")).toEqual({ ok: false, error: expect.stringContaining("Reload the page") });
    expect(S.otpCalls).toBe(0);
  });

  it("while Supabase does not demand the token, nothing is sent and the operator is told once", async () => {
    live();
    S.enforced = false;
    const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { startOwnerSignIn } = await actions();
    expect((await startOwnerSignIn("solo", "buyer@example.test", "tok")).ok).toBe(false);
    expect((await startOwnerSignIn("solo", "buyer@example.test", "tok")).ok).toBe(false);
    expect(S.otpCalls).toBe(0);
    expect(S.alerts.map((a) => [a.event, a.severity])).toEqual([["signup_bot_check_not_enforced", "critical"]]);
    logs.mockRestore();
  });

  it("with a token that Supabase demands, the token goes along", async () => {
    live();
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("solo", "buyer@example.test", "tok")).toEqual({ ok: true });
    expect(S.otpArgs).toEqual([expect.objectContaining({ options: expect.objectContaining({ captchaToken: "tok" }) })]);
  });

  it("an existing account and a rehearsal still get a code without it", async () => {
    live();
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("signin", "owner@example.test")).toEqual({ ok: true });
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_x");
    expect(await startOwnerSignIn("solo", "owner@example.test")).toEqual({ ok: true });
    expect(JSON.stringify(S.otpArgs)).not.toContain("captchaToken");
  });

  it("a rehearsal with the check set up asks for the token too, and leaves Supabase's own setting alone", async () => {
    vi.stubEnv("HONE_BILLING_STRIPE_SECRET_KEY", "sk_test_x");
    vi.stubEnv("HONE_TURNSTILE_SITE_KEY", "1x00000000000000000000AA");
    S.enforced = false;
    const { startOwnerSignIn } = await actions();
    expect((await startOwnerSignIn("solo", "buyer@example.test")).ok).toBe(false);
    expect(await startOwnerSignIn("solo", "buyer@example.test", "tok")).toEqual({ ok: true });
    expect(S.otpCalls).toBe(1);
  });

  it("a token that Supabase refuses gets the same sentence", async () => {
    S.otpError = { message: "captcha protection: request disallowed (timeout-or-duplicate)", status: 400, code: "captcha_failed" };
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("signin", "owner@example.test", "old")).toEqual({ ok: false, error: expect.stringContaining("Reload the page") });
    expect(S.alerts).toEqual([]);
  });
});

describe("/signup email code: a mail server that refuses, and two requests at once", () => {
  it("a failed send says try again, and the operator hears of it once without the address", async () => {
    const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
    S.otpError = { message: "Error sending magic link email", status: 500, code: "unexpected_failure" };
    const { startOwnerSignIn } = await actions();
    const answer = { ok: false, error: "Sign-in is unavailable. Please try again." };
    expect(await startOwnerSignIn("solo", "buyer@example.test")).toEqual(answer);
    expect(await startOwnerSignIn("solo", "buyer@example.test")).toEqual(answer);
    expect(S.alerts.map((a) => [a.event, a.severity])).toEqual([["auth_email_not_sent", "critical"]]);
    expect(JSON.stringify([S.alerts, logs.mock.calls])).not.toContain("example.test");
    S.otpError = null;
    expect(await startOwnerSignIn("solo", "buyer@example.test")).toEqual({ ok: true });
    logs.mockRestore();
  });

  it("[seed 6714] two requests at once both say a code is on its way, though Supabase sends one", async () => {
    S.otpErrors = [null, { message: "For security purposes, you can only request this after 60 seconds.", status: 429, code: "over_email_send_rate_limit" }];
    const { startOwnerSignIn } = await actions();
    expect(await replayPair(() => startOwnerSignIn("solo", "buyer@example.test"))).toEqual([{ ok: true }, { ok: true }]);
    expect(S.otpCalls).toBe(2);
    expect(S.alerts).toEqual([]);
  });
});

describe("/signup email code: one answer whether or not the address has an account", () => {
  it("a returning sign-in for an unknown address (GoTrue: signups not allowed) answers ok", async () => {
    S.otpError = { message: "Signups not allowed for otp", status: 422 };
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("signin", "nobody@example.test")).toEqual({ ok: true });
  });

  it("a buyer whom Supabase refuses an account gets the same answer, and the operator hears of it once without the address", async () => {
    const logs = vi.spyOn(console, "error").mockImplementation(() => undefined);
    S.otpError = { message: "Signups not allowed for this instance", status: 403 };
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("signin", "nobody@example.test")).toEqual({ ok: true });
    expect(S.alerts).toEqual([]);
    expect(await startOwnerSignIn("solo", "buyer@example.test")).toEqual({ ok: true });
    expect(await startOwnerSignIn("studio", "buyer@example.test")).toEqual({ ok: true });
    expect(S.alerts.map((a) => [a.event, a.severity])).toEqual([["signup_new_account_refused", "critical"]]);
    expect(JSON.stringify([S.alerts, logs.mock.calls])).not.toContain("example.test");
    logs.mockRestore();
  });

  it.each([
    ["an address cooldown", { message: "For security purposes, you can only request this after 42 seconds.", status: 429, code: "over_email_send_rate_limit" }],
    ["the project email cap", { message: "Email rate limit exceeded", status: 429, code: "over_email_send_rate_limit" }],
  ])("%s from GoTrue answers ok and is reported", async (_label, err) => {
    S.otpError = err;
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("signin", "owner@example.test")).toEqual({ ok: true });
    expect(S.reported).toEqual(["/signup"]);
  });

  it("CONTROL: any other GoTrue failure is still the generic unavailable answer", async () => {
    S.otpError = { message: "upstream exploded", status: 500 };
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("solo", "owner@example.test")).toEqual({
      ok: false,
      error: "Sign-in is unavailable. Please try again.",
    });
  });
});

describe("/signup code check: limited like /login", () => {
  it("checks the code limiter with the normalised address before verifying", async () => {
    const { confirmOwnerCode } = await actions();
    await confirmOwnerCode("solo", " Owner@Example.TEST", "12345678");
    expect(S.codeArgs).toEqual([expect.objectContaining({ email: "owner@example.test" })]);
    expect(S.verifyCalls).toBe(1);
  });

  it("refuses with the ordinary invalid-code answer when the limiter says no, and verifies nothing", async () => {
    S.code = { allowed: false, retryAfterSeconds: 60 };
    const { confirmOwnerCode } = await actions();
    expect(await confirmOwnerCode("solo", "owner@example.test", "12345678")).toEqual({
      ok: false,
      error: "That code is invalid or expired. Try again or request a new code.",
    });
    expect(S.verifyCalls).toBe(0);
  });
});

describe("/signup trusted browser: the same signed cookie and own bucket as /login", () => {
  it("a good code issues the signed sign-in browser cookie; a refused code issues none", async () => {
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
    const { SIGN_IN_BROWSER_COOKIE, signInBrowserId } = await import("@/lib/auth/sign-in-browser");
    const { confirmOwnerCode } = await actions();
    S.code = { allowed: false, retryAfterSeconds: 60 };
    await confirmOwnerCode("signin", "owner@example.test", "12345678");
    expect(S.set).toEqual([]);
    S.code = { allowed: true };
    await confirmOwnerCode("signin", "owner@example.test", "12345678");
    expect(S.set.map((c) => c.name)).toEqual([SIGN_IN_BROWSER_COOKIE]);
    expect(signInBrowserId(S.set[0].value, "owner@example.test")).not.toBeNull();
  });

  it.each([
    ["a wrong or expired code", "Token has expired or is invalid"],
    ["an unknown address", "Signups not allowed for otp"],
  ])("%s that GoTrue refuses issues no cookie and reads as the ordinary invalid-code answer", async (_label, message) => {
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
    S.verifyError = { message };
    const { confirmOwnerCode } = await actions();
    expect(await confirmOwnerCode("signin", "owner@example.test", "87654321")).toEqual({
      ok: false,
      error: "That code is invalid or expired. Try again or request a new code.",
    });
    expect(S.verifyCalls).toBe(1);
    expect(S.set).toEqual([]);
  });

  it("while the address is flooded, a signed browser still gets a code and can check it", async () => {
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
    const { SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie } = await import("@/lib/auth/sign-in-browser");
    S.jar.set(SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie("owner@example.test", { secure: true })!.value);
    S.floodedAddress = true;
    const { startOwnerSignIn, confirmOwnerCode } = await actions();
    expect(await startOwnerSignIn("signin", "owner@example.test")).toEqual({ ok: true });
    expect(S.otpCalls).toBe(1);
    expect(await confirmOwnerCode("signin", "owner@example.test", "12345678")).toMatchObject({ ok: true });
    expect(S.linkArgs[0].browserId).toEqual(expect.any(String));
    expect(S.codeArgs[0].browserId).toBe(S.linkArgs[0].browserId);
  });

  it("CONTROL: while the address is flooded, a browser without the cookie is refused", async () => {
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
    S.floodedAddress = true;
    const { startOwnerSignIn } = await actions();
    expect((await startOwnerSignIn("signin", "owner@example.test")).ok).toBe(false);
    expect(S.otpCalls).toBe(0);
  });

  it("a cookie signed for another address gets no bucket of its own", async () => {
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
    const { SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie } = await import("@/lib/auth/sign-in-browser");
    S.jar.set(SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie("other@example.test", { secure: true })!.value);
    const { startOwnerSignIn } = await actions();
    await startOwnerSignIn("signin", "owner@example.test");
    expect(S.linkArgs[0].browserId ?? null).toBeNull();
  });

  it("without a usable secret it fails closed like /login: no cookie honoured or issued, sign-in still works", async () => {
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
    const { SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie } = await import("@/lib/auth/sign-in-browser");
    S.jar.set(SIGN_IN_BROWSER_COOKIE, issueSignInBrowserCookie("owner@example.test", { secure: true })!.value);
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", "");
    const { startOwnerSignIn, confirmOwnerCode } = await actions();
    expect(await startOwnerSignIn("signin", "owner@example.test")).toEqual({ ok: true });
    expect(await confirmOwnerCode("signin", "owner@example.test", "12345678")).toMatchObject({ ok: true });
    expect(S.linkArgs[0].browserId ?? null).toBeNull();
    expect(S.codeArgs[0].browserId ?? null).toBeNull();
    expect(S.set.filter((cookie) => cookie.name === SIGN_IN_BROWSER_COOKIE)).toEqual([]);
  });
});

it("[seed 6715] only the winning code verification issues the sign-in cookie", async () => {
  vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", SECRET);
  const { SIGN_IN_BROWSER_COOKIE } = await import("@/lib/auth/sign-in-browser");
  const { confirmOwnerCode } = await actions();
  S.useOnce = true;
  try {
    const results = await replayPair(() => confirmOwnerCode("signin", "owner@example.test", "12345678"));
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(S.verifyCalls).toBe(2);
    expect(S.set.filter(cookie => cookie.name === SIGN_IN_BROWSER_COOKIE)).toHaveLength(1);
  } finally { S.useOnce = false; }
});
