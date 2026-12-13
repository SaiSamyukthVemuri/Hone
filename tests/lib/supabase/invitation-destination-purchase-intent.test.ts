import { describe, expect, it, vi } from "vitest";
import { invitationDestination } from "@/lib/supabase/invitation-destination";

// Codex P2 (#2112): a signed-out buyer who picked a plan and holds only TEAM invitations (practitioner or receptionist)
// keeps the purchase destination. Accepting one would make a membership that claim_hone_signup refuses, and the purchase
// revokes them anyway (0437). An owner invitation, which is what the operator's invitation always is, still goes to
// acceptance, and so does an unreadable list.
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ scheduleOwnerSignupAlerts: vi.fn() }));
vi.mock("@/lib/desk/flag", () => ({ isDeskEnabled: () => false }));

const USER = "0c7b1a8e-2f4d-4e6a-9b1c-3d5e7f9a1b2c";
const PLAN = "/no-access?plan=solo";
type Answer = { data: unknown; error: unknown };
const client = (reconcile: Answer, list: Answer) =>
  ({
    rpc: vi.fn(async (fn: string) => (fn === "reconcile_my_pending_invitation" ? reconcile : fn === "my_pending_invitations" ? list : { data: null, error: { message: "unexpected" } })),
  }) as unknown as Parameters<typeof invitationDestination>[0];
const ok = (data: unknown): Answer => ({ data, error: null });
const invites = (...roles: string[]) => ok(roles.map((role, i) => ({ id: "i" + i, studio_name: "S" + i, role })));

describe("a buyer with a selected plan and pending invitations", () => {
  it.each([
    ["acceptance_required", ["practitioner"]],
    ["acceptance_required", ["receptionist"]],
    ["ambiguous", ["practitioner", "receptionist"]],
  ])("%s with team invitations %j reaches checkout", async (status, roles) => {
    const r = await invitationDestination(client(ok({ status }), invites(...roles)), PLAN, USER);
    expect(r.dest).toBe(PLAN);
  });

  it.each([
    ["acceptance_required", ["owner"]],
    ["ambiguous", ["practitioner", "owner"]],
  ])("%s with an owner invitation %j (the operator's kind) goes to acceptance, as before", async (status, roles) => {
    const r = await invitationDestination(client(ok({ status }), invites(...roles)), PLAN, USER);
    expect(r.dest).toBe("/accept-invitation");
  });

  it("an unreadable or empty invitation list goes to acceptance, as before", async () => {
    expect((await invitationDestination(client(ok({ status: "ambiguous" }), { data: null, error: { message: "db" } }), PLAN, USER)).dest).toBe("/accept-invitation");
    expect((await invitationDestination(client(ok({ status: "ambiguous" }), ok([])), PLAN, USER)).dest).toBe("/accept-invitation");
  });

  it("without a selected plan a team invitation still goes to acceptance", async () => {
    expect((await invitationDestination(client(ok({ status: "acceptance_required" }), invites("practitioner")), "/dashboard", USER)).dest).toBe("/accept-invitation");
  });
});
