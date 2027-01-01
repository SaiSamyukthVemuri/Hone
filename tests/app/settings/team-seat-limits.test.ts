import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { TeamSeats } from "@/lib/subscriptions/team-seats";
import { FRONT_DESK_OFF_MESSAGE } from "@/lib/team-seats/errors";

const deps = vi.hoisted(() => ({
  insert: vi.fn(),
  seats: vi.fn(),
  send: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email/client", () => ({
  getResendTransport: () => ({ emails: { send: deps.send } }),
  FROM_ADDRESS: "test@example.test",
}));
vi.mock("@/lib/subscriptions/owner-team-seats", () => ({
  getOwnerTeamSeats: deps.seats,
}));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({
    practitioner: { id: "owner", role: "owner", display_name: "Owner" },
    studio: { id: "studio", name: "Test" },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        ilike: () => chain,
        maybeSingle: async () => ({ data: null, error: null }),
        insert: deps.insert,
      };
      return chain;
    },
  }),
}));
import { InviteForm } from "@/app/(app)/settings/team/InviteForm";
import { invitePractitionerAction } from "@/app/(app)/settings/team/actions";

const studio: TeamSeats = {
  plan: "studio",
  practitioner_limit: 3,
  practitioner_used: 1,
  receptionist_limit: 1,
  receptionist_used: 0,
};
const solo: TeamSeats = {
  plan: "solo",
  practitioner_limit: 1,
  practitioner_used: 1,
  receptionist_limit: 0,
  receptionist_used: 0,
};
function submit(role: string) {
  const form = new FormData();
  form.set("email", "desk@example.test");
  form.set("role", role);
  return invitePractitionerAction(form);
}
beforeEach(() => {
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
  vi.resetAllMocks();
  deps.seats.mockResolvedValue(studio);
  deps.insert.mockResolvedValue({ error: null });
  deps.send.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

const ORIGIN = "https://studio.example.test";

describe("paid team invitations", () => {
  it("Solo shows the full-team state and has no receptionist invite control", () => {
    const html = renderToStaticMarkup(
      createElement(InviteForm, { signInOrigin: ORIGIN, seats: solo }),
    );
    expect(html).toContain("No team seats");
    expect(html).not.toContain("<form");
  });
  it("offers a receptionist independently when the practitioner seats are full", () => {
    const html = renderToStaticMarkup(
      createElement(InviteForm, {
        signInOrigin: ORIGIN,
        seats: { ...studio, practitioner_used: 3 },
      }),
    );
    expect(html).toMatch(/<option[^>]+value="receptionist"[^>]*selected/);
    expect(html).toMatch(/<option[^>]+value="owner"[^>]*disabled/);
  });
  // HON-70 (Sam, 6 Dec 2026): receptionist invitations follow the studio's RECEPTIONIST ENTITLEMENT (receptionist_limit: 0390's live seat
  // grants, the plan's included one and any an admin granted), never the Front Desk env flag HONE_RECEPTIONIST_DESK_ENABLED.
  it("the receptionist entitlement decides, never the desk flag: offered with the flag off, greyed out when the one seat is used", () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    expect(
      renderToStaticMarkup(createElement(InviteForm, { signInOrigin: ORIGIN, seats: studio })),
    ).toContain('value="receptionist"');
    expect(
      renderToStaticMarkup(
        createElement(InviteForm, {
          signInOrigin: ORIGIN,
          seats: { ...studio, receptionist_used: 1 },
        }),
      ),
    ).toMatch(/<option[^>]+value="receptionist"[^>]*disabled/);
  });
  it("with the desk flag off, a Studio with a receptionist entitlement is sent the invitation", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    expect(await submit("receptionist")).toMatchObject({ ok: true });
    expect(deps.insert).toHaveBeenCalledWith(expect.objectContaining({ role: "receptionist" }));
    expect(deps.send).toHaveBeenCalledOnce();
  });
  it("Solo with an admin-granted receptionist seat is offered and sent the invitation, with the desk flag off", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    const granted = { ...solo, receptionist_limit: 1 };
    deps.seats.mockResolvedValue(granted);
    expect(
      renderToStaticMarkup(createElement(InviteForm, { signInOrigin: ORIGIN, seats: granted })),
    ).toMatch(/<option[^>]+value="receptionist"[^>]*selected/);
    expect(await submit("receptionist")).toMatchObject({ ok: true });
    expect(deps.insert).toHaveBeenCalledWith(expect.objectContaining({ role: "receptionist" }));
    expect(deps.send).toHaveBeenCalledOnce();
  });
  // The per-studio Front Desk rollout list (0390's trigger) stays the ACTIVATION control: an entitled studio that is not on it is refused by
  // the database, and the owner is told why in plain words, never a generic failure.
  it("an entitled studio that Front Desk is not switched on for is refused with a plain message and no email", async () => {
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    deps.insert.mockResolvedValue({ error: { code: "P0001", message: "front_desk_not_enabled" } });
    expect(await submit("receptionist")).toEqual({ ok: false, error: FRONT_DESK_OFF_MESSAGE });
    expect(deps.send).not.toHaveBeenCalled();
  });
  it("keeps the existing invitation flow for studios outside subscription billing", async () => {
    deps.seats.mockResolvedValue(null);
    vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "false");
    const html = renderToStaticMarkup(
      createElement(InviteForm, { signInOrigin: ORIGIN, seats: null }),
    );
    expect(html).toContain('value="receptionist"');
    expect(await submit("receptionist")).toMatchObject({ ok: true });
    expect(deps.insert).toHaveBeenCalledWith(expect.objectContaining({ role: "receptionist" }));
  });
  it("creates a receptionist invitation for a subscribed Studio", async () => {
    expect(await submit("receptionist")).toMatchObject({ ok: true });
    expect(deps.insert).toHaveBeenCalledWith(
      expect.objectContaining({ role: "receptionist" }),
    );
    expect(deps.send).toHaveBeenCalledOnce();
  });
  it("refuses receptionist requests for Solo even when the form is submitted directly", async () => {
    deps.seats.mockResolvedValue(solo);
    expect(await submit("receptionist")).toMatchObject({ ok: false });
    expect(deps.insert).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });
  it.each([
    ["owner", "HN001", "practitioner"],
    ["receptionist", "HN002", "receptionist"],
  ])(
    "returns a useful seat error for %s without emailing",
    async (role, code, label) => {
      deps.insert.mockResolvedValue({ error: { code } });
      const res = await submit(role);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toContain(label);
      expect(deps.send).not.toHaveBeenCalled();
    },
  );
  it("reports a plan lookup failure without offering or emailing the seat", async () => {
    deps.seats.mockRejectedValue(new Error("database unavailable"));
    expect(await submit("receptionist")).toMatchObject({
      ok: false,
      error: expect.stringContaining("Try again"),
    });
    expect(deps.insert).not.toHaveBeenCalled();
    expect(deps.send).not.toHaveBeenCalled();
  });
});
