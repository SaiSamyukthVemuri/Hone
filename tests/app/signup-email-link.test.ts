import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({ otp: vi.fn(), exchange: vi.fn(), user: vi.fn(), rpc: vi.fn(), jar: new Map<string, string>(), set: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { signInWithOtp: h.otp, exchangeCodeForSession: h.exchange, getUser: h.user }, rpc: h.rpc,
}) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({
  get: (name: string) => (h.jar.has(name) ? { value: h.jar.get(name) } : undefined),
  set: (name: string, value: string, options: unknown) => { h.jar.set(name, value); h.set(name, value, options); },
}) }));
vi.mock("@/lib/analytics/server", () => ({ identifyServerUser: vi.fn(), captureServerEvent: vi.fn() }));
vi.mock("@/lib/supabase/queries", () => ({ listActiveStudioMemberships: async () => [] }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  redirect: (to: string) => { throw new Error("redirect " + to); },
  notFound: () => { throw new Error("404"); },
}));
import { startOwnerSignIn } from "@/app/signup/actions";
import SignupPage from "@/app/signup/page";
import { GET } from "@/app/(auth)/auth/callback/route";

const ORIGIN = "https://hone.example.test";
const open = async (url: URL) => renderToStaticMarkup(await SignupPage({ searchParams: Promise.resolve(Object.fromEntries(url.searchParams)) }));
const landing = async (url: URL) => {
  const to = await open(url).then(() => "the form", (error: Error) => error.message);
  return to.startsWith("redirect ") ? new URL(to.slice(9), ORIGIN) : to;
};
const follow = async (url: URL) => new URL((await GET(new Request(url))).headers.get("location")!);

async function linkFromEmail(plan: string): Promise<URL> {
  expect(await startOwnerSignIn(plan, "owner@example.test")).toEqual({ ok: true });
  expect(h.otp.mock.calls[0][0].options.emailRedirectTo).toBe(ORIGIN + "/signup");
  const link = new URL(h.otp.mock.calls[0][0].options.emailRedirectTo);
  link.searchParams.set("code", "pkce");
  return link;
}

beforeEach(() => {
  vi.clearAllMocks();
  h.jar.clear();
  vi.stubEnv("NEXT_PUBLIC_APP_ORIGIN", ORIGIN);
  vi.stubEnv("HONE_BILLING_WEBHOOK_SECRET", "whsec_fixture");
  vi.stubEnv("HONE_SELF_SERVE_CHECKOUT_ENABLED", "true");
  h.otp.mockResolvedValue({ error: null });
  h.rpc.mockResolvedValue({ data: null, error: null });
  h.user.mockResolvedValue({ data: { user: null } });
  h.exchange.mockResolvedValue({ data: { user: { id: "11111111-2222-4333-8444-555555555555" } }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("the link in the sign-up email", () => {
  it.each([["solo", "/no-access?plan=solo"], ["studio", "/no-access?plan=studio"], ["signin", "/dashboard"]])(
    "%s: signs in and goes on to %s", async (plan, end) => {
      const callback = (await landing(await linkFromEmail(plan))) as URL;
      expect(callback.pathname).toBe("/auth/callback");
      const back = await follow(callback);
      expect(h.exchange).toHaveBeenCalledWith("pkce");
      h.user.mockResolvedValue({ data: { user: { id: "u1", email: "owner@example.test" } } });
      expect(String(await landing(back))).toBe(ORIGIN + end);
    });

  it.each(["solo", "studio"])("%s: a link that cannot be used comes back to the sign-up form with the plan and says what to do", async (plan) => {
    h.exchange.mockResolvedValue({ data: { user: null }, error: { code: "bad_code_verifier" } });
    const back = await follow((await landing(await linkFromEmail(plan))) as URL);
    expect(back.origin + back.pathname).toBe(ORIGIN + "/signup");
    expect(back.searchParams.get("plan")).toBe(plan);
    expect(await open(back)).toContain("Ask for a new code");
  });

  it.each(["solo", "studio"])("%s: a link that Supabase refuses keeps the plan as well", async (plan) => {
    await linkFromEmail(plan);
    const html = await open(new URL("/signup?error=access_denied&error_code=otp_expired", ORIGIN));
    expect(html).toContain("Ask for a new code");
    expect(html).toContain(plan === "solo" ? "Solo, $49" : "Studio, $99");
    expect(html).not.toContain("Choose your plan");
  });

  it("on another device a failed link asks for the plan again and says what to do", async () => {
    const link = await linkFromEmail("studio");
    h.jar.clear();
    h.exchange.mockResolvedValue({ data: { user: null }, error: { code: "bad_code_verifier" } });
    const html = await open(await follow((await landing(link)) as URL));
    expect(html).toContain("Ask for a new code");
    expect(html).toContain("Choose your plan");
  });

  it("the choice is a short, server-only cookie for this page, and an ordinary visit ignores it", async () => {
    await linkFromEmail("studio");
    expect(h.set).toHaveBeenCalledWith("hone_signup_choice", "studio", { httpOnly: true, sameSite: "lax", secure: true, path: "/signup", maxAge: 3600 });
    expect(await open(new URL("/signup", ORIGIN))).toContain("Choose your plan");
    const named = await open(new URL("/signup?plan=solo&error_code=link", ORIGIN));
    expect(named).toContain("Solo, $49");
    expect(named).not.toContain("Studio, $99");
  });

  it("the choice is stored the same way for an address without an account, so the answer tells nothing", async () => {
    h.otp.mockResolvedValue({ error: { message: "Signups not allowed for otp" } });
    expect(await startOwnerSignIn("signin", "nobody@example.test")).toEqual({ ok: true });
    expect(h.set).toHaveBeenCalledWith("hone_signup_choice", "signin", expect.anything());
  });

  it.each(["/signup/other", "/signupx", "//signup", "https://outside.example.test/signup"])("a refused sign-in for %s goes to the login page", async (next) => {
    h.exchange.mockResolvedValue({ data: { user: null }, error: { code: "synthetic" } });
    const url = new URL("/auth/callback", ORIGIN);
    url.searchParams.set("code", "x");
    url.searchParams.set("next", next);
    expect(String(await follow(url))).toBe(ORIGIN + "/login?error=auth");
  });
});
