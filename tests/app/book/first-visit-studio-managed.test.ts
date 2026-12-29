import { replayPair } from "../../helpers/replay";
vi.mock("@/lib/booking/first-visit-setup", () => ({ loadFirstVisitSetup: async () => ({ consents: [], cardPolicy: "disabled" }) }));
import { beforeEach, expect, it, vi } from "vitest";

const studio = vi.hoisted(() => ({ row: {} as Record<string, unknown> }));
const admin = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => {} }) }));
vi.mock("@/lib/rate-limit/public", () => ({
  limitPublicBooking: async () => ({ allowed: true }),
  limitPublicSlots: async () => ({ allowed: true }),
  RATE_LIMIT_MESSAGE: "slow down",
}));
vi.mock("@/lib/booking/queries", () => ({ getStudioBySlug: async () => studio.row }));
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));

import {
  firstVisitPractitionersAction,
  firstVisitSlotsAction,
  startFirstVisitBookingAction,
} from "@/app/book/[slug]/first-visit-actions";

const SERVICE = "55555555-5555-4555-8555-555555555555";
const UNAVAILABLE = "Online booking is not available here right now.";

function startForm() {
  const fd = new FormData();
  for (const [k, v] of Object.entries({
    slug: "studio", service_id: SERVICE, starts_at: "2027-01-12T15:00:00Z",
    name: "Synthetic Client", email: "synthetic@example.test", phone: "4165550142",
  })) fd.set(k, v);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  studio.row = { id: "studio-1", slug: "studio", booking_steps_v6_enabled: true, studio_managed_appointments: true };
});

it("refuses every first-visit step when the studio manages appointments itself", async () => {
  expect(await firstVisitPractitionersAction({ slug: "studio", serviceId: SERVICE })).toEqual({ ok: false, error: UNAVAILABLE });
  expect(await firstVisitSlotsAction({ slug: "studio", serviceId: SERVICE, practitionerId: null, from: "2027-01-12", days: 7 }))
    .toEqual({ ok: false, error: UNAVAILABLE });
  expect(await startFirstVisitBookingAction(startForm())).toEqual({ ok: false, error: UNAVAILABLE });
  expect(admin.from).not.toHaveBeenCalled();
  expect(admin.rpc).not.toHaveBeenCalled();
});

it("still reaches the service check when the studio takes online bookings", async () => {
  studio.row = { ...studio.row, studio_managed_appointments: false };
  admin.from.mockReturnValue({
    select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  });
  expect(await firstVisitPractitionersAction({ slug: "studio", serviceId: SERVICE })).toEqual({ ok: false, error: "Service not found." });
});

it("blocks direct first visits under the legacy waitlist override before creating a hold", async () => {
  studio.row = { ...studio.row, studio_managed_appointments: false };
  vi.stubEnv("NEW_CLIENT_WAITLIST_STUDIO_SLUGS", "studio");
  try {
    admin.from.mockReturnValue({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({
        data: { new_client_admission_mode: "open", new_client_admission_mode_set_at: null }, error: null,
      }) }) }),
    });
    expect(await startFirstVisitBookingAction(startForm())).toEqual({ ok: false, error: UNAVAILABLE });
    expect(admin.from.mock.calls).toEqual([["studios"]]);
    expect(admin.rpc).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("seed 6404 admits only the reservation winner for two first visits with no session cookie", async () => {
  studio.row = { ...studio.row, studio_managed_appointments: false };
  admin.from.mockImplementation((table: string) => {
    const row = table === "studios"
      ? { new_client_admission_mode: "open", new_client_admission_mode_set_at: "2026-01-01" }
      : { id: SERVICE, active: true, modality: "consultation", name: "Consultation" };
    return { select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: row, error: null }) };
  });
  const held = new Map<string,string>();
  admin.rpc.mockImplementation(async (op: string, args: Record<string,string>) => {
    expect(op).toBe("start_first_visit_booking");
    expect(args.p_previous_session_token_hash).toBeNull();
    if (held.has(args.p_starts_at)) return { data: { result: "slot_held" } };
    held.set(args.p_starts_at, args.p_session_token_hash);
    return { data: { result: "created", client_id: "new", hold_id: "hold", starts_at: args.p_starts_at, expires_at: args.p_session_expires_at } };
  });
  const results = await replayPair(() => startFirstVisitBookingAction(startForm()));
  expect(results).toContainEqual(expect.objectContaining({ ok: true, holdId: "hold" }));
  expect(results).toContainEqual(expect.objectContaining({ ok: false, code: "slot_taken" }));
  expect(held.size).toBe(1);
  expect(admin.rpc.mock.calls[0][1].p_session_token_hash).not.toBe(admin.rpc.mock.calls[1][1].p_session_token_hash);
});
