import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A receptionist who signs in AGAIN (acceptance already done) gets reconcile_my_pending_invitation = no_invitation. The callback used to keep the default
// /dashboard, which sends a user with no practitioner membership to /no-access and its paid-signup form. An active receptionist must land on the desk.
const h = vi.hoisted(() => ({ exchange: vi.fn(), reconcile: vi.fn(), rows: vi.fn(), practitioners: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { exchangeCodeForSession: h.exchange }, rpc: h.reconcile, from: h.from }),
}));
vi.mock("@/lib/analytics/server", () => ({ identifyServerUser: vi.fn(), captureServerEvent: vi.fn() }));
import { GET } from "@/app/(auth)/auth/callback/route";

const ORIGIN = "https://hone.example.test";
const USER = "11111111-2222-4333-8444-555555555555";
const req = (next?: string) => {
  const u = new URL("/auth/callback", ORIGIN);
  u.searchParams.set("code", "synthetic-code");
  if (next !== undefined) u.searchParams.set("next", next);
  return new Request(u);
};
const loc = async (next?: string) => (await GET(req(next))).headers.get("location");

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
  h.exchange.mockResolvedValue({ data: { user: { id: USER } }, error: null });
  h.reconcile.mockResolvedValue({ data: { status: "no_invitation" }, error: null });
  h.rows.mockResolvedValue({ data: [{ id: "r1" }], error: null });
  h.practitioners.mockResolvedValue({ data: [], error: null });
  // select().eq().eq().limit() chains, as lib/desk/entry.ts reads studio_receptionists and practitioners
  h.from.mockImplementation((table: string) => {
    const q: Record<string, unknown> = {};
    q.eq = () => q;
    q.limit = () => (table === "practitioners" ? h.practitioners() : h.rows());
    return { select: () => q };
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("repeat sign-in routing for an active receptionist", () => {
  it("no_invitation + active receptionist row + desk on lands on /desk, not /dashboard", async () => {
    expect(await loc()).toBe(`${ORIGIN}/desk`);
    expect(h.from).toHaveBeenCalledWith("studio_receptionists");
  });
  it("an explicit same-origin next is kept (the receptionist asked for that page)", async () => {
    expect(await loc("/settings/team")).toBe(`${ORIGIN}/settings/team`);
  });
  it("a practitioner who is ALSO a receptionist keeps the practitioner landing", async () => {
    h.practitioners.mockResolvedValue({ data: [{ id: "p1" }], error: null });
    expect(await loc()).toBe(`${ORIGIN}/dashboard`);
  });
  it("no receptionist row: the ordinary /dashboard landing is unchanged", async () => {
    h.rows.mockResolvedValue({ data: [], error: null });
    expect(await loc()).toBe(`${ORIGIN}/dashboard`);
  });
  it("a failed read never blocks sign-in and never invents a desk visit", async () => {
    h.rows.mockResolvedValue({ data: null, error: { message: "x" } });
    expect(await loc()).toBe(`${ORIGIN}/dashboard`);
  });
  it("desk flag off: no read at all, /dashboard as today", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    expect(await loc()).toBe(`${ORIGIN}/dashboard`);
    expect(h.from).not.toHaveBeenCalled();
  });
});
