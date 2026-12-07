import { beforeEach, describe, expect, it, vi } from "vitest";

// AUD1878-02/03. /signup's email code and code check reuse /login's practitioner limiters (#2076), and the answer never
// says whether an address already has an account: GoTrue's "signups not allowed" and its email-send limits read as ok.

const S = vi.hoisted(() => ({
  otpError: null as null | { message: string; status?: number; code?: string },
  otpCalls: 0,
  verifyCalls: 0,
  link: { allowed: true } as { allowed: boolean; retryAfterSeconds?: number },
  code: { allowed: true } as { allowed: boolean; retryAfterSeconds?: number },
  linkArgs: [] as Array<{ email: string }>,
  codeArgs: [] as Array<{ email: string }>,
  reported: [] as string[],
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
  cookies: async () => ({ get: () => undefined, delete: () => undefined }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("@/lib/subscriptions/plans", async (orig) => ({
  ...(await orig<typeof import("@/lib/subscriptions/plans")>()),
  isSelfServeCheckoutEnabled: () => true,
}));
vi.mock("@/lib/supabase/invitation-destination", () => ({
  invitationDestination: async (_db: unknown, next: string) => ({ dest: next, clearSelection: false }),
}));
vi.mock("@/lib/supabase/selected-studio", () => ({ clearSelectedStudioId: async () => undefined }));
vi.mock("@/lib/rate-limit/public", async (orig) => ({
  ...(await orig<typeof import("@/lib/rate-limit/public")>()),
  limitPractitionerSignInLink: async (a: { email: string }) => (S.linkArgs.push(a), S.link),
  limitPractitionerSignInCode: async (a: { email: string }) => (S.codeArgs.push(a), S.code),
}));
vi.mock("@/lib/auth/provider-email-limit", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth/provider-email-limit")>()),
  reportProviderEmailLimit: (_e: unknown, route: string) => (S.reported.push(route), "address_cooldown"),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: {
      signInWithOtp: async () => {
        S.otpCalls += 1;
        return { error: S.otpError };
      },
      verifyOtp: async () => {
        S.verifyCalls += 1;
        return { data: { user: { id: "u1" } }, error: null };
      },
    },
  }),
}));

beforeEach(() => {
  S.otpError = null;
  S.otpCalls = 0;
  S.verifyCalls = 0;
  S.link = { allowed: true };
  S.code = { allowed: true };
  S.linkArgs = [];
  S.codeArgs = [];
  S.reported = [];
});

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

  it("does not limit the Google path, which sends no email", async () => {
    const { startOwnerSignIn } = await actions();
    await startOwnerSignIn("solo").catch(() => undefined);
    expect(S.linkArgs).toEqual([]);
  });
});

describe("/signup email code: one answer whether or not the address has an account", () => {
  it("a returning sign-in for an unknown address (GoTrue: signups not allowed) answers ok", async () => {
    S.otpError = { message: "Signups not allowed for otp", status: 422 };
    const { startOwnerSignIn } = await actions();
    expect(await startOwnerSignIn("signin", "nobody@example.test")).toEqual({ ok: true });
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
    await confirmOwnerCode("solo", " Owner@Example.TEST", "123456");
    expect(S.codeArgs).toEqual([expect.objectContaining({ email: "owner@example.test" })]);
    expect(S.verifyCalls).toBe(1);
  });

  it("refuses with the ordinary invalid-code answer when the limiter says no, and verifies nothing", async () => {
    S.code = { allowed: false, retryAfterSeconds: 60 };
    const { confirmOwnerCode } = await actions();
    expect(await confirmOwnerCode("solo", "owner@example.test", "123456")).toEqual({
      ok: false,
      error: "That code is invalid or expired. Try again or request a new code.",
    });
    expect(S.verifyCalls).toBe(0);
  });
});
