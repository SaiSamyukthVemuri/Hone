import { beforeEach, describe, expect, it, vi } from "vitest";
import { invitationDestination } from "@/lib/supabase/invitation-destination";

// HON-84: every sign-in path that links an invitation (the auth callback AND #1878's email-code sign-in, app/signup/actions.ts)
// goes through invitationDestination, so it is the one place that starts the owner's signup-alert drain: after a linked or
// already_linked answer, for the signed-in account only, and never for any other answer.
const h = vi.hoisted(() => ({ schedule: vi.fn(), flag: false }));
vi.mock("@/lib/platform-alerts/signup-alert-server", () => ({ scheduleOwnerSignupAlerts: h.schedule }));
vi.mock("@/lib/desk/flag", () => ({ isDeskEnabled: () => h.flag }));

const USER = "0c7b1a8e-2f4d-4e6a-9b1c-3d5e7f9a1b2c";
const client = (data: unknown, error: unknown = null) =>
  ({ rpc: vi.fn().mockResolvedValue({ data, error }) }) as unknown as Parameters<typeof invitationDestination>[0];

beforeEach(() => h.schedule.mockReset());

describe("invitationDestination schedules the owner signup alert", () => {
  it.each(["linked", "already_linked"])("after %s, for the signed-in account", async (status) => {
    await invitationDestination(client({ status, role: "owner" }), "/dashboard", USER);
    expect(h.schedule).toHaveBeenCalledTimes(1);
    expect(h.schedule).toHaveBeenCalledWith(USER);
  });

  it.each([
    [{ status: "acceptance_required" }],
    [{ status: "conflict" }],
    [{ status: "ambiguous" }],
    [{ status: "none" }],
    [null],
  ])("not after %j", async (answer) => {
    await invitationDestination(client(answer), "/dashboard", USER);
    expect(h.schedule).not.toHaveBeenCalled();
  });

  it("never blocks sign-in: a failing reconcile keeps the destination and schedules nothing", async () => {
    const broken = { rpc: vi.fn().mockRejectedValue(new Error("db")) } as unknown as Parameters<typeof invitationDestination>[0];
    await expect(invitationDestination(broken, "/dashboard", USER)).resolves.toEqual({ dest: "/dashboard", clearSelection: false, answered: false });
    expect(h.schedule).not.toHaveBeenCalled();
  });

  it("a reconcile that returns an error is no status: data alongside it is ignored and sign-in continues", async () => {
    await expect(
      invitationDestination(client({ status: "acceptance_required" }, { message: "db" }), "/dashboard", USER),
    ).resolves.toEqual({ dest: "/dashboard", clearSelection: false, answered: false });
    expect(h.schedule).not.toHaveBeenCalled();
  });

  it("keeps routing a linked multi-studio account to the chooser", async () => {
    await expect(invitationDestination(client({ status: "linked", choose_studio: true }), "/x", USER)).resolves.toEqual({ dest: "/dashboard", clearSelection: true, answered: true });
    expect(h.schedule).toHaveBeenCalledWith(USER);
  });
});
