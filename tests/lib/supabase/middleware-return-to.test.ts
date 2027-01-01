import { beforeEach, describe, expect, it, vi } from "vitest";
import { EARLIER_PRIVACY_PATH } from "@/lib/legal/policy-dates";
import { NextRequest } from "next/server";
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: null, error: null }) } }) }));
vi.mock("@/lib/admin", () => ({ isAdmin: () => false }));
import { middleware } from "@/middleware";
import { updateSession } from "@/lib/supabase/middleware";
const ORIGIN = "https://hone.example.test";
const req = (pathAndQuery: string) => new NextRequest(new URL(pathAndQuery, ORIGIN));
beforeEach(() => vi.clearAllMocks());
describe("signed-out redirect", () => {
  it.each(["/terms/2026-11-22", "/privacy/2026-11-22", "/terms/2026-11-22-corrected", "/privacy/2026-11-22-corrected", "/sms-terms/2026-11-22", EARLIER_PRIVACY_PATH])("%s opens without signing in", async (path) => {
    expect((await updateSession(req(path))).status).toBe(200);
  });
  it.each(["/terms/other", "/privacy/anything", "/terms/2026-11-22/x", "/privacy/2026-11-222", "/terms/2026-12-26"])("%s is not opened with them", async (path) => {
    const res = await updateSession(req(path));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/login");
  });
  it("permanently forwards an old link and applies sign-in on the new route", async () => {
    const first = await middleware(req("/settings/waitlist?followup=1"));
    expect(first.status).toBe(308);
    const destination = first.headers.get("location");
    expect(destination).toBe(ORIGIN + "/waitlist?followup=1");
    const second = await middleware(req(destination!));
    expect(new URL(second.headers.get("location")!).pathname).toBe("/login");
    expect(second.headers.get("set-cookie")).toContain("hone_return_to=waitlist_followup");
  });
  it("preserves a filtered search URL through the permanent move", async () => {
    const query = "?q=sample%20person&section=invited&page=2";
    const result = await middleware(req("/settings/waitlist/search" + query));
    expect(result.status).toBe(308);
    expect(result.headers.get("location")).toBe(ORIGIN + "/waitlist/search" + query);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
  });
  it("still redirects to /login, and remembers the follow-up page as a key (HttpOnly, Lax, secure on https)", async () => {
    const res = await updateSession(req("/waitlist?followup=1"));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/login");
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("hone_return_to=waitlist_followup");
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/Max-Age=3600/i);
    expect(cookie).toMatch(/Path=\//i);
  });
  it("the plain page remembers the plain key", async () => {
    expect((await updateSession(req("/waitlist"))).headers.get("set-cookie") ?? "").toContain("hone_return_to=waitlist;");
  });
  // #1878, found on the Twin: deployed, the middleware sees the billing link's query re-serialized
  // (`next=%2Fsettings%2Fsubscription`), so the encoded spelling must be remembered too, as the same key.
  it.each([
    "/open-studio?studio=0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b&next=/settings/subscription",
    "/open-studio?studio=0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b&next=%2Fsettings%2Fsubscription",
  ])("the billing link %s remembers the billed studio's subscription page", async (target) => {
    const res = await updateSession(req(target));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/login");
    expect(res.headers.get("set-cookie") ?? "").toContain(
      "hone_return_to=open_studio_subscription_0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b;",
    );
  });
  it.each([
    "/open-studio?studio=0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b&next=%2F%2Fevil.example",
    "/open-studio?studio=0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b&next=%2Fdashboard",
    "/open-studio?studio=0b1c2d3e-4f50-4a61-8b72-9c8d7e6f5a4b&next=%2Fsettings%2Fsubscription&x=1",
    "/settings/team",
    "/dashboard",
    "/waitlist?followup=1&x=//evil.com",
    "/waitlist?next=https://evil.com",
    "/waitlist/replies",
    "/clients",
  ])("%s still redirects to /login and remembers NOTHING", async (target) => {
    const res = await updateSession(req(target));
    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location") ?? "").pathname).toBe("/login");
    expect((res.headers.get("set-cookie") ?? "").includes("hone_return_to")).toBe(false);
  });
});
describe("the emailed portal signup link is public by exact shape", () => {
  const redirectsToLogin = (res: Response) => res.status >= 300 && res.status < 400 && new URL(res.headers.get("location") ?? "/", ORIGIN).pathname === "/login";
  const token = "a".repeat(43);
  it("a signed-out new client can open /portal/signup/<token>", async () => {
    expect(redirectsToLogin(await updateSession(req(`/portal/signup/${token}`)))).toBe(false);
  });
  it.each(["/portal/signup", `/portal/signupx/${token}`, `/portal/signup/${token}/extra`])(
    "%s is NOT public: a signed-out request is redirected to /login",
    async (path) => {
      expect(redirectsToLogin(await updateSession(req(path)))).toBe(true);
    },
  );
});
describe("the portal profile photo is admitted to the portal realm by exact path", () => {
  const redirectsToLogin = (res: Response) => res.status >= 300 && res.status < 400 && new URL(res.headers.get("location") ?? "/", ORIGIN).pathname === "/login";
  it("/portal/profile-photo reaches its own portal-session check", async () => {
    expect(redirectsToLogin(await updateSession(req("/portal/profile-photo?v=1")))).toBe(false);
  });
  it.each(["/portal/profile-photox", "/portal/profile-photo/x"])("%s is NOT public", async (path) => {
    expect(redirectsToLogin(await updateSession(req(path)))).toBe(true);
  });
});
describe("Stripe webhook routes are public by EXACT path only", () => {
  const post = (path: string) => middleware(new NextRequest(new URL(path, ORIGIN), { method: "POST", body: "{}" }));
  const redirectsToLogin = (res: Response) => res.status >= 300 && res.status < 400 && new URL(res.headers.get("location") ?? "/", ORIGIN).pathname === "/login";
  it.each(["/api/stripe/webhook", "/api/stripe/webhook-us"])("%s is NOT redirected to /login", async (path) => {
    expect(redirectsToLogin(await post(path))).toBe(false);
  });
  it.each(["/api/stripe/webhook-usx", "/api/stripe/webhook/x", "/api/stripe/refresh", "/api/stripe/webhook-eu", "/api/stripe/webhook-us-extra"])(
    "%s is NOT public: a signed-out request is redirected to /login",
    async (path) => {
      expect(redirectsToLogin(await post(path))).toBe(true);
    },
  );
});
