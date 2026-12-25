import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ studio: {} as Record<string, unknown>, contexts: [] as Record<string, unknown>[] }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => {} }) }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicBooking: async () => ({ allowed: true }),
  limitPublicSlots: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "slow down",
}));
vi.mock("@/lib/booking/queries", () => ({ getStudioBySlug: async () => s.studio }));
vi.mock("@/lib/booking/horizon", () => ({ horizonRangeInStudioTz: () => ({ minDateStr: "2031-01-01", maxDateStr: "2031-12-31" }) }));
vi.mock("@/lib/booking/holds", () => ({ otherClientsHoldReservations: async () => ({ ok: true, rows: [] }) }));
vi.mock("@/lib/booking/first-visit-capability", () => ({ getFirstVisitCapability: async () => null }));
vi.mock("@/lib/booking/public-slot-range", async (original) => ({
  ...(await original<object>()),
  loadPublicSlotsByDate: async (_admin: unknown, ctx: Record<string, unknown>) => {
    s.contexts.push(ctx);
    return { ok: true, scanned: [], skippedOutsideHorizon: [], byDate: [] };
  },
}));
const ANA = "33333333-3333-4333-8333-333333333333";
const SERVICE = "55555555-5555-4555-8555-555555555555";
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    from: () => ({
      select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({
        data: { id: SERVICE, name: "Synthetic consultation", modality: "consultation", active: true, default_duration_minutes: 30 }, error: null,
      }) }) }) }),
    }),
    rpc: async () => ({ data: [{ practitioner_id: ANA, public_name: "Synthetic one" }], error: null }),
  }),
}));

import { firstVisitSlotsAction } from "@/app/book/[slug]/first-visit-actions";

async function context(studio: Record<string, unknown>, practitionerId: string | null) {
  s.studio = { id: "studio-1", slug: "studio", timezone: "UTC", buffer_minutes: 0, booking_steps_v6_enabled: true, ...studio };
  const r = await firstVisitSlotsAction({ slug: "studio", serviceId: SERVICE, practitionerId, from: "2031-01-06", days: 7 });
  expect(r).toEqual({ ok: true, days: [] });
  expect(s.contexts).toHaveLength(1);
  return s.contexts[0]!;
}

beforeEach(() => {
  s.contexts.length = 0;
});

describe("which hours a first visit is offered", () => {
  it("a chosen practitioner is offered by their own hours once the owner turns individual hours on", async () => {
    expect(await context({ practitioner_hours_enabled: true }, ANA)).toMatchObject({
      practitionerId: ANA, practitionerHoursEnabled: true, practitionerCapacityEnabled: false,
    });
  });

  it("a studio that has not switched on keeps the studio's hours", async () => {
    expect(await context({}, ANA)).toMatchObject({ practitionerHoursEnabled: false, practitionerCapacityEnabled: false });
    s.contexts.length = 0;
    expect(await context({}, null)).toMatchObject({
      practitionerId: null, anyAvailableServiceId: null, practitionerHoursEnabled: false, practitionerCapacityEnabled: false,
    });
  });

  it.each(["practitioner_hours_enabled", "public_practitioner_choice_enabled"])(
    "Any available asks who can take the service once the owner turns on %s",
    async (flag) => {
      expect(await context({ [flag]: true }, null)).toMatchObject({
        practitionerId: null, anyAvailableServiceId: SERVICE, practitionerCapacityEnabled: false,
        practitionerHoursEnabled: flag === "practitioner_hours_enabled",
        practitionerChoiceEnabled: flag === "public_practitioner_choice_enabled",
      });
    },
  );
});
