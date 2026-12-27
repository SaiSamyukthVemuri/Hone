"use server";

import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { addDays } from "@/lib/booking/tz";
import { estimateCapacity } from "@/lib/waitlist/consultation-capacity";
import { computeConsultationFitForWindow, consultationWindow } from "@/lib/waitlist/send-time-fit";

export type WindowCapacityResult =
  | { ok: true; fit: number; outstanding: number; open: number; outstandingScope: OutstandingScope }
  | { ok: false };

export type OutstandingScope = "window" | "all";

const FUNCTION_ABSENT = new Set(["PGRST202", "42883"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_WINDOW_DAYS = 365;

export async function estimateWindowCapacityAction(input: {
  serviceId: string;
  windowDays: number;
  allowedWeekdays: number[] | null;
}): Promise<WindowCapacityResult> {
  try {
    if (
      typeof input?.serviceId !== "string" || !UUID.test(input.serviceId) ||
      !Number.isInteger(input.windowDays) || input.windowDays < 1 || input.windowDays > MAX_WINDOW_DAYS
    ) {
      return { ok: false };
    }
    const weekdays = input.allowedWeekdays;
    if (weekdays !== null && (!Array.isArray(weekdays) || weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) {
      return { ok: false };
    }

    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (practitioner.role !== "owner") return { ok: false };

    if (!studio.slug || !studio.timezone || !studio.public_booking_horizon_months ||
        !Number.isFinite(studio.buffer_minutes)) return { ok: false };
    const window = consultationWindow(studio);

    const session = await createClient();
    const [computed, rpc] = await Promise.all([
      computeConsultationFitForWindow(input, window, studio),
      session.rpc("count_competing_waitlist_invitations", {
        p_studio_id: studio.id,
        p_from: window.firstDate,
        p_to: addDays(window.firstDate, input.windowDays - 1),
        p_weekdays: weekdays === null || weekdays.length === 0 ? null : weekdays,
      }),
    ]);
    if (!computed.ok) return { ok: false };
    let outstanding: number;
    let outstandingScope: OutstandingScope;
    if (!rpc.error) {
      if (typeof rpc.data !== "number" || !Number.isInteger(rpc.data) || rpc.data < 0) return { ok: false };
      outstanding = rpc.data;
      outstandingScope = "window";
    } else if (FUNCTION_ABSENT.has(rpc.error.code)) {
      const live = await session
        .from("new_client_waitlist_invitations")
        .select("id", { count: "exact", head: true })
        .eq("studio_id", studio.id)
        .is("redeemed_at", null)
        .is("expired_at", null)
        .is("released_at", null)
        .is("declined_at", null)
        .gt("expires_at", new Date().toISOString());
      if (live.error || typeof live.count !== "number" || !Number.isSafeInteger(live.count) || live.count < 0) return { ok: false };
      outstanding = live.count;
      outstandingScope = "all";
    } else {
      return { ok: false };
    }

    return { ok: true, ...estimateCapacity(computed.fit, outstanding), outstandingScope };
  } catch {
    return { ok: false };
  }
}
