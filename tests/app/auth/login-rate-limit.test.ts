import { beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  lookup: vi.fn(),
  signInWithOtp: vi.fn(),
  verifyOtp: vi.fn(),
  linkLimit: vi.fn(),
  codeLimit: vi.fn(),
}));
vi.mock("@/lib/auth/pending-invitation-lookup", () => ({ findPendingInvitationId: h.lookup }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { signInWithOtp: h.signInWithOtp, verifyOtp: h.verifyOtp } }),
}));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://hone.test" }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, delete: () => {} }),
  headers: async () => new Headers({ "x-real-ip": "203.0.113.9" }),
}));
vi.mock("@/lib/rate-limit/public", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit/public")>()),
  limitPractitionerSignInLink: h.linkLimit,
  limitPractitionerSignInCode: h.codeLimit,
}));
import { requestPractitionerMagicLinkAction, verifyLoginCodeAction } from "@/app/(auth)/login/actions";
import { RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";
import { LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  h.lookup.mockResolvedValue({ id: null, failed: false });
  h.signInWithOtp.mockResolvedValue({ error: null });
  h.verifyOtp.mockResolvedValue({ data: { user: null }, error: { message: "Token has expired or is invalid" } });
  h.linkLimit.mockResolvedValue({ allowed: true });
  h.codeLimit.mockResolvedValue({ allowed: true });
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

  it("a configuration failure still says the link could not be sent", async () => {
    h.signInWithOtp.mockResolvedValue({ error: { message: "Error sending magic link email", status: 500 } });
    expect(await requestPractitionerMagicLinkAction("jane.doe@example.com")).toMatchObject({ ok: false });
  });
});

describe("sign-in code: guesses are limited per address, whatever the visitor's address", () => {
  beforeEach(() => vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "true"));

  it("checks the limit with the normalised address before the code is verified", async () => {
    await verifyLoginCodeAction(" Jane.Doe@Example.com ", "123456");
    expect(h.codeLimit).toHaveBeenCalledTimes(1);
    expect((h.codeLimit.mock.calls[0][0] as { email: string }).email).toBe("jane.doe@example.com");
    expect(h.verifyOtp).toHaveBeenCalledTimes(1);
  });

  it("a refused guess never reaches the provider and gets the same generic answer", async () => {
    h.codeLimit.mockResolvedValue({ allowed: false, retryAfterSeconds: 600 });
    expect(await verifyLoginCodeAction("jane.doe@example.com", "123456")).toEqual({ ok: false, error: LOGIN_CODE_FAILED_MESSAGE });
    expect(h.verifyOtp).not.toHaveBeenCalled();
  });

  it("a malformed code is refused before the limiter is charged", async () => {
    await verifyLoginCodeAction("jane.doe@example.com", "12ab");
    expect(h.codeLimit).not.toHaveBeenCalled();
  });
});
