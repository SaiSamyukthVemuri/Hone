import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { TeamSeats } from "@/lib/subscriptions/team-seats";
import { FRONT_DESK_FULL_MESSAGE, FRONT_DESK_OFF_MESSAGE } from "@/lib/team-seats/errors";

// A receptionist invitation is allowed only when BOTH gates allow it: the plan's receptionist seats (0388, HN002) and the Front Desk switch and
// grants (0390). Each gate refuses with its own message and writes nothing, in either order of failure. #1820 and #1878 each own one gate; this pins them together.

const deps = vi.hoisted(() => ({ insert: vi.fn(), seats: vi.fn(), summary: vi.fn(), send: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/email/client", () => ({ getResendTransport: () => ({ emails: { send: deps.send } }), FROM_ADDRESS: "test@example.test" }));
vi.mock("@/lib/team-seats/summary", () => ({ readFrontDeskSummary: deps.summary }));
vi.mock("@/lib/subscriptions/owner-team-seats", () => ({ getOwnerTeamSeats: deps.seats }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentPractitionerWithStudio: async () => ({ practitioner: { id: "owner", role: "owner", display_name: "Owner" }, studio: { id: "studio", name: "Test" } }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: () => {
      const chain = { select: () => chain, eq: () => chain, ilike: () => chain, maybeSingle: async () => ({ data: null, error: null }), insert: deps.insert };
      return chain;
    },
  }),
}));
import { InviteForm } from "@/app/(app)/settings/team/InviteForm";
import { invitePractitionerAction } from "@/app/(app)/settings/team/actions";

const plan = (receptionist_limit: number, receptionist_used = 0): TeamSeats => ({ plan: "studio", practitioner_limit: 3, practitioner_used: 1, receptionist_limit, receptionist_used });
const desk = (o: { switchOn?: boolean; seatsAvailable?: number }) => ({ switchOn: true, seatsAvailable: 1, seatLimit: 1, seatsActive: 0, seatsReserved: 0, ...o });
const invite = () => {
  const form = new FormData();
  form.set("email", "desk@example.test");
  form.set("role", "receptionist");
  return invitePractitionerAction(form);
};
const nothingWritten = () => {
  expect(deps.insert).not.toHaveBeenCalled();
  expect(deps.send).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.stubEnv("HONE_RECEPTIONIST_DESK_ENABLED", "true");
  vi.resetAllMocks();
  deps.seats.mockResolvedValue(plan(1));
  deps.summary.mockResolvedValue(desk({}));
  deps.insert.mockResolvedValue({ error: null });
  deps.send.mockResolvedValue({ error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("a receptionist invitation needs the plan seat AND the Front Desk seat", () => {
  it("CONTROL: both gates allow it, and the invitation is made", async () => {
    expect(await invite()).toMatchObject({ ok: true });
    expect(deps.insert).toHaveBeenCalledWith(expect.objectContaining({ role: "receptionist" }));
  });

  it("the plan allows it but the Front Desk is OFF: refused with the Front Desk message, nothing written", async () => {
    deps.summary.mockResolvedValue(desk({ switchOn: false }));
    expect(await invite()).toEqual({ ok: false, error: FRONT_DESK_OFF_MESSAGE });
    nothingWritten();
  });

  it("the plan allows it but no Front Desk seat is free: refused with the Front Desk message, nothing written", async () => {
    deps.summary.mockResolvedValue(desk({ seatsAvailable: 0 }));
    expect(await invite()).toEqual({ ok: false, error: FRONT_DESK_FULL_MESSAGE });
    nothingWritten();
  });

  it("the plan includes no receptionist (limit 0) while the Front Desk is fine: refused with the plan's message, nothing written", async () => {
    deps.seats.mockResolvedValue(plan(0));
    const res = await invite();
    expect(res).toEqual({ ok: false, error: "Receptionist invitations are unavailable for this studio." });
    nothingWritten();
  });

  it("the database refuses on the plan (HN002) while the Front Desk is fine: the plan's message, not a Front Desk one, and no email", async () => {
    deps.insert.mockResolvedValue({ error: { code: "HN002" } });
    const res = await invite();
    expect(res).toEqual({ ok: false, error: "No receptionist seat is available on this plan. Check the team and pending invitations." });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("the database refuses on the Front Desk while the plan is fine: the Front Desk's message, and no email", async () => {
    deps.insert.mockResolvedValue({ error: { code: "P0001", message: "front_desk_seat_limit_reached" } });
    expect(await invite()).toEqual({ ok: false, error: FRONT_DESK_FULL_MESSAGE });
    expect(deps.send).not.toHaveBeenCalled();
  });

  it("the form offers the receptionist option only when both gates allow it", () => {
    const html = (seats: TeamSeats, receptionistInvites: "available" | "off" | "full") =>
      renderToStaticMarkup(createElement(InviteForm, { seats, deskEnabled: true, receptionistInvites }));
    expect(html(plan(1), "available")).toMatch(/<option[^>]+value="receptionist"(?![^>]*disabled)/);
    expect(html(plan(1), "off")).toMatch(/<option[^>]+value="receptionist"[^>]*disabled/);
    expect(html(plan(1), "full")).toMatch(/<option[^>]+value="receptionist"[^>]*disabled/);
    expect(html(plan(1, 1), "available")).toMatch(/<option[^>]+value="receptionist"[^>]*disabled/);
    expect(html(plan(0), "available")).not.toContain('value="receptionist"');
  });
});
