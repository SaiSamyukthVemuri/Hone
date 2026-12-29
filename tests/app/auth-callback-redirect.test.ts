import { beforeEach, describe, expect, it, vi } from "vitest";
import { replayPair } from "@/tests/helpers/replay";

const h = vi.hoisted(() => ({ exchange: vi.fn(), reconcile: vi.fn(), capture: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { exchangeCodeForSession: h.exchange }, rpc: h.reconcile,
}) }));
vi.mock("@/lib/analytics/server", () => ({ captureServerEvent: h.capture }));
import { GET } from "@/app/(auth)/auth/callback/route";
const ORIGIN = "https://hone.example.test";
function request(next?: string) {
  const url = new URL("/auth/callback", ORIGIN);
  url.searchParams.set("code", "synthetic-code");
  if (next !== undefined) url.searchParams.set("next", next);
  return new Request(url);
}
beforeEach(() => {
  vi.clearAllMocks();
  h.exchange.mockResolvedValue({ data: { user: { id: "11111111-2222-4333-8444-555555555555" } }, error: null });
  h.reconcile.mockResolvedValue({ data: null, error: null });
});
describe("successful auth callback redirect boundary", () => {
  it("reconciles and records one sign-in when a single-use code is replayed concurrently", async () => {
    const codes = new Set(["synthetic-code"]);
    h.exchange.mockImplementation(async (code: string) => codes.delete(code)
      ? { data: { user: { id: "11111111-2222-4333-8444-555555555555" } }, error: null }
      : { data: { user: null }, error: { code: "already_used" } });

    const responses = await replayPair(() => GET(request()));
    expect(responses.map(r => r.headers.get("location")).sort()).toEqual([
      `${ORIGIN}/dashboard`, `${ORIGIN}/login?error=auth`,
    ]);
    expect(h.reconcile).toHaveBeenCalledExactlyOnceWith("reconcile_my_pending_invitation");
    expect(h.identify).toHaveBeenCalledOnce();
    expect(h.capture).toHaveBeenCalledOnce();
  });
  it.each(["//outside.example.test/path"])("refuses host-changing or non-path suffix %s", async (next) => {
    const response = await GET(request(next));
    expect(response.headers.get("location")).toBe(`${ORIGIN}/dashboard`);
    expect(h.exchange).toHaveBeenCalledExactlyOnceWith("synthetic-code");
    expect(h.reconcile).toHaveBeenCalledExactlyOnceWith("reconcile_my_pending_invitation");
  });
  it("defaults a missing destination and preserves opaque analytics", async () => {
    expect((await GET(request())).headers.get("location")).toBe(`${ORIGIN}/dashboard`);
    expect(h.capture).toHaveBeenCalledOnce();
  });
  it.each([["acceptance_required", "/accept-invitation"], ["conflict", "/no-access?reason=invite-conflict"], ["ambiguous", "/accept-invitation"]])("preserves invitation routing %s", async (status, path) => {
    h.reconcile.mockResolvedValue({ data: { status }, error: null });
    expect((await GET(request("@outside.example.test"))).headers.get("location")).toBe(`${ORIGIN}${path}`);
  });
  it("preserves multi-studio selection clearing", async () => {
    h.reconcile.mockResolvedValue({ data: { status: "linked", choose_studio: true }, error: null });
    const response = await GET(request("/settings/team"));
    expect(response.headers.get("location")).toBe(`${ORIGIN}/dashboard`);
    expect(response.headers.get("set-cookie")).toContain("hone_selected_studio=;");
  });
  it("reconciliation rejection still signs in to a safe destination", async () => {
    h.reconcile.mockRejectedValue(new Error("synthetic refusal"));
    expect((await GET(request("@outside.example.test"))).headers.get("location")).toBe(`${ORIGIN}/dashboard`);
  });
  it("a successful sign-in marks this browser for the address, with no address in clear", async () => {
    vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", "test-secret-for-sign-in-browser-cookie-0123456789");
    vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "test-appointment-signing-secret-0123456789abcdef");
    h.exchange.mockResolvedValue({ data: { user: { id: "11111111-2222-4333-8444-555555555555", email: "jane.doe@example.com" } }, error: null });
    const cookie = (await GET(request())).headers.get("set-cookie") ?? "";
    vi.unstubAllEnvs();
    expect(cookie).toMatch(/hone_signin_browser=v1\./);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(cookie).not.toMatch(/jane|example\.com/i);
  });
  it("failed exchange retains the login error destination", async () => {
    h.exchange.mockResolvedValue({ data: { user: null }, error: { code: "synthetic" } });
    expect((await GET(request("@outside.example.test"))).headers.get("location")).toBe(`${ORIGIN}/login?error=auth`);
    expect(h.reconcile).not.toHaveBeenCalled();
  });
});
