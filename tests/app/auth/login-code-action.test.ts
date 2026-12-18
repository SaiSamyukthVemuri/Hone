import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const h = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  reconcile: vi.fn(),
  rows: vi.fn(),
  practitioners: vi.fn(),
  from: vi.fn(),
  redirect: vi.fn((to: string) => {
    throw new Error(`REDIRECT:${to}`);
  }),
  jar: new Map<string, string>(),
  deleted: [] as string[],
  set: [] as string[],
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    auth: { verifyOtp: h.verifyOtp },
    rpc: (fn: string, ...args: unknown[]) => (fn === "front_desk_access" ? Promise.resolve({ data: ["s1"], error: null }) : h.reconcile(fn, ...args)),
    from: h.from,
  }),
}));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: h.redirect }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    get: (name: string) => (h.jar.has(name) ? { name, value: h.jar.get(name) } : undefined),
    set: (name: string, value: string) => {
      h.set.push(name);
      h.jar.set(name, value);
    },
    delete: (name: string) => {
      h.deleted.push(name);
      h.jar.delete(name);
    },
  }),
}));
import { verifyLoginCodeAction } from "@/app/(auth)/login/actions";
import { LOGIN_CODE_FAILED_MESSAGE } from "@/lib/auth/sign-in-options";
import { returnToDestination } from "@/lib/auth/return-to";
const USER = "11111111-2222-4333-8444-555555555555";
const EMAIL = "twin-owner-1@twin.example.com";
const FAILED = { ok: false, error: LOGIN_CODE_FAILED_MESSAGE };
async function landing(email = EMAIL, code = "123456"): Promise<string> {
  try {
    const r = await verifyLoginCodeAction(email, code);
    return `RETURNED:${JSON.stringify(r)}`;
  } catch (e) {
    return (e as Error).message.replace(/^REDIRECT:/, "");
  }
}
beforeEach(() => {
  vi.clearAllMocks();
  h.jar.clear();
  h.deleted.length = 0;
  h.set.length = 0;
  vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", "true");
  vi.stubEnv("SIGNIN_BROWSER_COOKIE_SECRET", "test-cookie-secret-for-sign-in-browser-0123456789");
  vi.stubEnv("APPOINTMENT_SIGNING_SECRET", "test-appointment-signing-secret-0123456789abcdef");
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
  h.verifyOtp.mockResolvedValue({ data: { user: { id: USER }, session: {} }, error: null });
  h.reconcile.mockResolvedValue({ data: { status: "no_invitation" }, error: null });
  h.rows.mockResolvedValue({ data: [], error: null });
  h.practitioners.mockResolvedValue({ data: [{ id: "p1" }], error: null });
  h.from.mockImplementation((table: string) => {
    const q: Record<string, unknown> = {};
    q.eq = () => q;
    q.limit = () => (table === "practitioners" ? h.practitioners() : h.rows());
    return { select: () => q };
  });
});
afterEach(() => vi.unstubAllEnvs());
describe("flag off", () => {
  it.each([undefined, "false", "1", ""])("refuses a crafted call without calling Supabase (HONE_LOGIN_CODE_ENTRY_ENABLED=%j)", async (v) => {
    vi.stubEnv("HONE_LOGIN_CODE_ENTRY_ENABLED", v);
    expect(await verifyLoginCodeAction(EMAIL, "123456")).toEqual(FAILED);
    expect(h.verifyOtp).not.toHaveBeenCalled();
    expect(h.redirect).not.toHaveBeenCalled();
  });
});
describe("success lands where the emailed link would", () => {
  it("verifies the trimmed, lower-cased email with type \"email\" (never a signup)", async () => {
    await landing("  Twin-Owner-1@Twin.Example.com ", " 123 456 ");
    expect(h.verifyOtp).toHaveBeenCalledWith({ email: EMAIL, token: "123456", type: "email" });
  });
  it("owner (practitioner row) lands on /dashboard", async () => {
    expect(await landing()).toBe("/dashboard");
    expect(h.set).toContain("hone_signin_browser");
  });
  it("practitioner lands on /dashboard", async () => {
    expect(await landing("twin-practitioner-1@twin.example.com")).toBe("/dashboard");
  });
  it("receptionist only (active receptionist row, no practitioner row) lands on /desk", async () => {
    h.rows.mockResolvedValue({ data: [{ id: "r1", studio_id: "s1" }], error: null });
    h.practitioners.mockResolvedValue({ data: [], error: null });
    expect(await landing("twin-receptionist-1@twin.example.com")).toBe("/desk");
  });
  it("a newly linked receptionist in two desk studios goes to the chooser and the studio selection is cleared", async () => {
    h.reconcile.mockResolvedValue({ data: { status: "linked", role: "receptionist", choose_studio: true }, error: null });
    expect(await landing()).toBe("/desk/choose");
    expect(h.deleted).toContain("hone_selected_studio");
  });
  it("an invitation that needs acceptance goes to /accept-invitation", async () => {
    h.reconcile.mockResolvedValue({ data: { status: "acceptance_required" }, error: null });
    expect(await landing()).toBe("/accept-invitation");
  });
  it("a valid return-to key is honoured and consumed", async () => {
    h.jar.set("hone_return_to", "waitlist");
    expect(await landing()).toBe(returnToDestination("waitlist"));
    expect(h.deleted).toContain("hone_return_to");
  });
  it("a junk return-to value is ignored and still consumed", async () => {
    h.jar.set("hone_return_to", "//evil.example");
    expect(await landing()).toBe("/dashboard");
    expect(h.deleted).toContain("hone_return_to");
  });
});
describe("failure is generic", () => {
  it.each([
    ["Token has expired or is invalid"],
    ["Email rate limit exceeded"],
    ["User not found"],
  ])("Supabase error %j returns the fixed message, never its text", async (message) => {
    h.verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { message } });
    const r = await verifyLoginCodeAction(EMAIL, "123456");
    expect(r).toEqual(FAILED);
    expect(JSON.stringify(r)).not.toContain(message);
    expect(h.redirect).not.toHaveBeenCalled();
  });
  it.each([
    ["not-an-email", "123456"],
    [EMAIL, "12345"],
    [EMAIL, "abcdef"],
    [EMAIL, "12345678901"],
  ])("malformed input (%j, %j) is refused before Supabase with the same message", async (email, code) => {
    expect(await verifyLoginCodeAction(email, code)).toEqual(FAILED);
    expect(h.verifyOtp).not.toHaveBeenCalled();
  });
  it("an unknown address and a wrong code read the same", async () => {
    h.verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { message: "Signups not allowed for otp" } });
    const unknown = await verifyLoginCodeAction("nobody@twin.example.com", "123456");
    h.verifyOtp.mockResolvedValue({ data: { user: null, session: null }, error: { message: "Token has expired or is invalid" } });
    const wrong = await verifyLoginCodeAction(EMAIL, "654321");
    expect(unknown).toEqual(wrong);
  });
});
