import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Controlled live acceptance at /signup: with public signup off, only a listed email is sent a sign-in code, and Google
// sign-in stays off (no email is known in advance). An unlisted email gets the same generic answer as today, and no
// Auth call is made. Synthetic addresses only.

const h = vi.hoisted(() => ({
  createClient: vi.fn(),
  otp: vi.fn(),
  oauth: vi.fn(),
  verify: vi.fn(),
  user: vi.fn(),
  memberships: vi.fn(),
  limitLink: vi.fn(),
  limitCode: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: h.createClient }));
vi.mock("@/lib/app-origin", () => ({ getRequiredAppOrigin: () => "https://app.example.test" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, delete: () => {}, set: () => {} }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7" }),
}));
vi.mock("@/lib/rate-limit/public", async (orig) => ({
  ...(await orig<typeof import("@/lib/rate-limit/public")>()),
  limitPractitionerSignInLink: h.limitLink,
  limitPractitionerSignInCode: h.limitCode,
}));
vi.mock("@/lib/supabase/invitation-destination", () => ({
  invitationDestination: async (_db: unknown, next: string) => ({ dest: next, clearSelection: false }),
}));
vi.mock("@/lib/supabase/selected-studio", () => ({ clearSelectedStudioId: async () => {} }));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: h.memberships }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error("redirect " + to); },
  notFound: () => { throw new Error("404"); },
}));

import { confirmOwnerCode, startOwnerSignIn } from "@/app/signup/actions";
import SignupPage from "@/app/signup/page";
import { INVITE_ONLY_MESSAGE } from "@/lib/auth/invite-only-copy";
import { RATE_LIMIT_MESSAGE } from "@/lib/rate-limit/public";

const LIST = "HONE_BILLING_ACCEPTANCE_EMAILS";
const FLAG = "HONE_SELF_SERVE_CHECKOUT_ENABLED";
const buyer = "buyer+acceptance@example.test";
const unavailable = { ok: false, error: "Sign-in is unavailable. Please try again." };
const page = async (query: Record<string, string> = { plan: "solo" }) =>
  renderToStaticMarkup(await SignupPage({ searchParams: Promise.resolve(query) }));

beforeEach(() => {
  vi.resetAllMocks();
  h.otp.mockResolvedValue({ error: null });
  h.oauth.mockResolvedValue({ data: { url: "https://accounts.example.test/o" }, error: null });
  h.verify.mockResolvedValue({ data: { user: { id: "u1" } }, error: null });
  h.user.mockResolvedValue({ data: { user: null } });
  h.memberships.mockResolvedValue([]);
  h.limitLink.mockResolvedValue({ allowed: true });
  h.limitCode.mockResolvedValue({ allowed: true });
  h.createClient.mockResolvedValue({
    auth: { signInWithOtp: h.otp, signInWithOAuth: h.oauth, verifyOtp: h.verify, getUser: h.user },
  });
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv(FLAG, "false");
  vi.stubEnv(LIST, buyer);
});
afterEach(() => vi.unstubAllEnvs());

describe("sign-in actions", () => {
  it("send a code to a listed email, whatever its case or whitespace", async () => {
    expect(await startOwnerSignIn("solo", "  Buyer+Acceptance@EXAMPLE.test ")).toEqual({ ok: true });
    expect(h.otp).toHaveBeenCalledWith(expect.objectContaining({ email: buyer }));
    expect(await confirmOwnerCode("solo", buyer, "12345678")).toEqual({ ok: true, destination: "/no-access?plan=solo" });
    expect(h.verify).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an empty list", "", buyer],
    ["a malformed list", buyer + ",*", buyer],
    ["an unset list (kill switch)", undefined, buyer],
  ])("refuse %s with today's generic answer and no Auth call", async (_label, list, email) => {
    if (list === undefined) delete process.env[LIST];
    else vi.stubEnv(LIST, list);
    expect(await startOwnerSignIn("solo", email)).toEqual(unavailable);
    expect(await startOwnerSignIn("signin", email)).toEqual(unavailable);
    expect(await confirmOwnerCode("solo", email, "12345678")).toEqual(unavailable);
    expect(h.createClient).not.toHaveBeenCalled();
  });

  it("show an unlisted email today's invite-only copy while the list is set, and send no code", async () => {
    const inviteOnly = { ok: false, error: INVITE_ONLY_MESSAGE };
    expect(INVITE_ONLY_MESSAGE).toMatch(/^Hone is currently invite-only/);
    expect(await startOwnerSignIn("solo", "other@example.test")).toEqual(inviteOnly);
    expect(await startOwnerSignIn("signin", "other@example.test")).toEqual(inviteOnly);
    expect(await confirmOwnerCode("solo", "other@example.test", "12345678")).toEqual(inviteOnly);
    expect(h.createClient).not.toHaveBeenCalled();
  });

  it("refuse everyone, with today's generic answer, when only the billing runtime flag is on", async () => {
    delete process.env[LIST];
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    expect(await startOwnerSignIn("solo", buyer)).toEqual(unavailable);
    expect(await confirmOwnerCode("solo", buyer, "12345678")).toEqual(unavailable);
    expect(h.createClient).not.toHaveBeenCalled();
  });

  it("keep Google sign-in off unless public signup is on", async () => {
    expect(await startOwnerSignIn("solo")).toEqual(unavailable);
    expect(h.createClient).not.toHaveBeenCalled();
    vi.stubEnv(FLAG, "true");
    expect(await startOwnerSignIn("solo")).toEqual({ ok: true, destination: "https://accounts.example.test/o" });
  });
});

describe("sign-in actions: the limiter runs before admission (the list cannot be probed without a limit)", () => {
  const inviteOnly = { ok: false, error: INVITE_ONLY_MESSAGE };

  it("an unlisted address over the limit gets the rate-limit answer, and no Auth call is made", async () => {
    h.limitLink.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });
    expect(await startOwnerSignIn("solo", "other@example.test")).toEqual({ ok: false, error: RATE_LIMIT_MESSAGE });
    expect(h.limitLink).toHaveBeenCalledWith(expect.objectContaining({ email: "other@example.test" }));
    expect(h.otp).not.toHaveBeenCalled();
    expect(h.createClient).not.toHaveBeenCalled();
  });

  it("an unlisted code check over the limit gets the ordinary invalid-code answer, and nothing is verified", async () => {
    h.limitCode.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });
    expect(await confirmOwnerCode("solo", "other@example.test", "12345678")).toEqual({
      ok: false,
      error: "That code is invalid or expired. Try again or request a new code.",
    });
    expect(h.verify).not.toHaveBeenCalled();
    expect(h.createClient).not.toHaveBeenCalled();
  });

  it("a listed address under the limit is sent a code, after one limiter check", async () => {
    expect(await startOwnerSignIn("solo", buyer)).toEqual({ ok: true });
    expect(h.limitLink).toHaveBeenCalledTimes(1);
    expect(h.otp).toHaveBeenCalledWith(expect.objectContaining({ email: buyer }));
  });

  it("an unlisted address under the limit gets invite-only, and the limiter still counted it", async () => {
    expect(await startOwnerSignIn("solo", "other@example.test")).toEqual(inviteOnly);
    expect(h.limitLink).toHaveBeenCalledTimes(1);
    expect(await confirmOwnerCode("solo", "other@example.test", "12345678")).toEqual(inviteOnly);
    expect(h.limitCode).toHaveBeenCalledTimes(1);
    expect(h.otp).not.toHaveBeenCalled();
    expect(h.verify).not.toHaveBeenCalled();
    expect(h.createClient).not.toHaveBeenCalled();
  });

  it("Google (no email) and an invalid plan are refused with no limiter call", async () => {
    expect(await startOwnerSignIn("solo")).toEqual(unavailable);
    expect(await startOwnerSignIn("nonsense", buyer)).toEqual(unavailable);
    expect(await confirmOwnerCode("nonsense", buyer, "12345678")).toEqual(unavailable);
    expect(h.limitLink).not.toHaveBeenCalled();
    expect(h.limitCode).not.toHaveBeenCalled();
    expect(h.createClient).not.toHaveBeenCalled();
  });
});

describe("the /signup page", () => {
  it("passes a sign-in link that lands here to the callback, and explains a refused one", async () => {
    await expect(page({ code: "a b" })).rejects.toThrow("redirect /auth/callback?next=%2Fsignup&code=a%20b");
    expect(await page({ error_code: "otp_expired" })).toContain("That link has expired or was already used.");
    expect(await page()).not.toContain("That link has expired");
  });

  it("renders the email form, without Google, for a signed-out visitor while the list is set", async () => {
    const html = await page();
    expect(html).toContain("Send me a code");
    expect(html).not.toContain("Continue with Google");
  });

  it("still offers Google once public signup is on", async () => {
    vi.stubEnv(FLAG, "true");
    expect(await page()).toContain("Continue with Google");
  });

  it("sends a signed-in listed buyer on to checkout", async () => {
    h.user.mockResolvedValue({ data: { user: { id: "u1", email: buyer } } });
    await expect(page()).rejects.toThrow("redirect /no-access?plan=solo");
  });

  it("offers a signed-in listed buyer with no plan both plans while public signup is off, never the empty /pricing", async () => {
    h.user.mockResolvedValue({ data: { user: { id: "u1", email: buyer } } });
    const html = await page({});
    expect(html).toContain('href="/signup?plan=solo"');
    expect(html).toContain('href="/signup?plan=studio"');
  });

  it("offers the same choice to a listed buyer who already owns a studio", async () => {
    h.user.mockResolvedValue({ data: { user: { id: "u1", email: buyer } } });
    h.memberships.mockResolvedValue([{ studio_id: "s1", role: "owner", studio_name: "Example" }]);
    expect(await page({})).toContain('href="/signup?plan=studio"');
  });

  it("still sends a signed-in user with no plan to /pricing once public signup is on", async () => {
    vi.stubEnv(FLAG, "true");
    h.user.mockResolvedValue({ data: { user: { id: "u1", email: buyer } } });
    await expect(page({})).rejects.toThrow("redirect /pricing");
  });

  it("is a 404 for a signed-in unlisted user, exactly as today", async () => {
    h.user.mockResolvedValue({ data: { user: { id: "u2", email: "other@example.test" } } });
    await expect(page()).rejects.toThrow("404");
  });

  it.each([["empty", ""], ["malformed", "*"], ["unset", undefined]])("is a 404 when the list is %s, even with the billing runtime flag on", async (_label, list) => {
    if (list === undefined) delete process.env[LIST];
    else vi.stubEnv(LIST, list);
    await expect(page()).rejects.toThrow("404");
    vi.stubEnv("HONE_BILLING_RUNTIME_ENABLED", "true");
    await expect(page()).rejects.toThrow("404");
  });
});
