import { beforeEach, describe, expect, it, vi } from "vitest";
import { invitationDestination } from "@/lib/supabase/invitation-destination";

const h = vi.hoisted(() => ({ from: vi.fn(), select: vi.fn(), eq: vi.fn(), gt: vi.fn(), ilike: vi.fn(), in: vi.fn(), limit: vi.fn() }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => ({ from: h.from }) }));
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ scheduleOwnerSignupAlerts: vi.fn() }));
vi.mock("@/lib/desk/flag", () => ({ isDeskEnabled: () => false }));

const USER = "0c7b1a8e-2f4d-4e6a-9b1c-3d5e7f9a1b2c";
const PLAN = "/no-access?plan=solo";
const IDENTITY = { id: USER, email: "studio_owner+test@example.test", email_confirmed_at: "2026-12-13T00:00:00Z" };
const client = (status: string, user = IDENTITY) => ({
  auth: { getUser: vi.fn().mockResolvedValue({ data: { user }, error: null }) },
  rpc: vi.fn(async (fn: string) => {
    if (fn === "reconcile_my_pending_invitation") return { data: { status }, error: null };
    throw new Error("Unexpected RPC");
  }),
}) as unknown as Parameters<typeof invitationDestination>[0];

beforeEach(() => {
  vi.resetAllMocks();
  const query = { select: h.select, eq: h.eq, gt: h.gt, ilike: h.ilike, in: h.in, limit: h.limit };
  for (const step of [h.from, h.select, h.eq, h.gt, h.ilike, h.in]) step.mockReturnValue(query);
  h.limit.mockResolvedValue({ data: [], error: null });
});

describe("a buyer with a selected plan and pending invitations", () => {
  it.each(["acceptance_required", "ambiguous"])("keeps the explicit plan on %s when there is no operator invitation", async (status) => {
    expect((await invitationDestination(client(status), PLAN, USER)).dest).toBe(PLAN);
    expect(h.from).toHaveBeenCalledExactlyOnceWith("pending_invitations");
    expect(h.select).toHaveBeenCalledExactlyOnceWith("id");
    expect(h.eq.mock.calls).toEqual([["status", "pending"], ["operator_origin", true]]);
    expect(h.ilike).toHaveBeenCalledExactlyOnceWith("email", "studio\\_owner+test@example.test");
    expect(h.limit).toHaveBeenCalledExactlyOnceWith(1);
  });

  it.each(["acceptance_required", "ambiguous"])("routes %s to acceptance when an operator invitation exists", async (status) => {
    h.limit.mockResolvedValue({ data: [{ id: "operator-invite" }], error: null });
    expect((await invitationDestination(client(status), PLAN, USER)).dest).toBe("/accept-invitation");
  });

  it.each([
    ["2026-12-12T23:59:59.999Z", PLAN],
    ["2026-12-13T00:00:00.000Z", PLAN],
    ["2026-12-13T00:00:00.001Z", "/accept-invitation"],
  ])("routes a buyer with a team invitation and an operator row expiring at %s by its expiry", async (expiresAt, dest) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-13T00:00:00Z"));
      h.limit.mockImplementation(async () => {
        const [column, cutoff] = h.gt.mock.calls.at(-1) ?? [];
        const expired = column === "expires_at" && expiresAt <= cutoff;
        return { data: expired ? [] : [{ id: "operator-invite" }], error: null };
      });
      expect((await invitationDestination(client("acceptance_required"), PLAN, USER)).dest).toBe(dest);
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to acceptance if the origin lookup fails", async () => {
    h.limit.mockResolvedValueOnce({ data: null, error: { code: "42501" } }).mockRejectedValueOnce(new Error("network"));
    expect((await invitationDestination(client("ambiguous"), PLAN, USER)).dest).toBe("/accept-invitation");
    expect((await invitationDestination(client("ambiguous"), PLAN, USER)).dest).toBe("/accept-invitation");
    expect(h.limit).toHaveBeenCalledTimes(2);
  });

  it.each([[[], PLAN], [[{ id: "operator-invite" }], "/accept-invitation"]])("keeps pre-0447 eligibility when the expiry column is absent", async (rows, dest) => {
    h.limit.mockResolvedValueOnce({ data: null, error: { code: "42703" } }).mockResolvedValueOnce({ data: rows, error: null });
    expect((await invitationDestination(client("acceptance_required"), PLAN, USER)).dest).toBe(dest);
    expect(h.gt).toHaveBeenCalledTimes(1);
    expect(h.eq.mock.calls).toEqual([["status", "pending"], ["operator_origin", true], ["status", "pending"], ["operator_origin", true]]);
    expect(h.ilike.mock.calls).toEqual([["email", "studio\\_owner+test@example.test"], ["email", "studio\\_owner+test@example.test"]]);
  });

  it("keeps acceptance if the legacy lookup also fails", async () => {
    h.limit.mockResolvedValue({ data: null, error: { code: "42703" } });
    expect((await invitationDestination(client("ambiguous"), PLAN, USER)).dest).toBe("/accept-invitation");
    expect(h.limit).toHaveBeenCalledTimes(2);
  });

  it.each([{ id: "foreign-user" }, { email_confirmed_at: "" }, { email: "" }])(
    "refuses an unsafe identity %j before opening the privileged lookup",
    async (over) => {
      expect((await invitationDestination(client("acceptance_required", { ...IDENTITY, ...over }), PLAN, USER)).dest).toBe("/accept-invitation");
      expect(h.from).not.toHaveBeenCalled();
    },
  );

  it("uses a literal comparison for an address containing a PostgREST wildcard", async () => {
    const user = { ...IDENTITY, email: "Buyer*@Example.Test" };
    expect((await invitationDestination(client("acceptance_required", user), PLAN, USER)).dest).toBe(PLAN);
    expect(h.in).toHaveBeenCalledExactlyOnceWith("email", ["Buyer*@Example.Test", "buyer*@example.test"]);
    expect(h.ilike).not.toHaveBeenCalled();
  });

  it("without a selected plan a pending invitation still goes to acceptance", async () => {
    expect((await invitationDestination(client("acceptance_required"), "/dashboard", USER)).dest).toBe("/accept-invitation");
    expect(h.from).not.toHaveBeenCalled();
  });
});
