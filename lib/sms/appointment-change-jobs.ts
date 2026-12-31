import "server-only";
import { after } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dispatchAppointmentChangeSms } from "./appointment-change-dispatch";
import { isLedgerMessageId } from "./delivery-ledger";
import { outboundSmsFence } from "./twilio";

// Constraint: the committed audit is durable even if the request ends before the callback runs.
export function scheduleAppointmentChangeSms(
  admin: SupabaseClient, studioId: string | null | undefined, appointmentId: string,
) {
  try {
    if (!isLedgerMessageId(studioId) || !isLedgerMessageId(appointmentId)) return;
    after(async () => {
      await dispatchAppointmentChangeSms(admin, { studioId, appointmentId }).catch(() => undefined);
    });
  } catch {
    // Constraint: the existing reminder job can claim the same event later.
  }
}

// Constraint: leave room for provider checks and a 15-second handoff inside the existing deadline.
const LATEST_START_MS = 25_000;
const MAX_CHANGE_CLAIMS = 8;

export function scheduleAppointmentChangeRecovery(admin: SupabaseClient, startedAt: number) {
  try {
    if (!outboundSmsFence().allowed || !Number.isFinite(startedAt)) return;
    after(async () => {
      for (let i = 0; i < MAX_CHANGE_CLAIMS; i++) {
        const elapsed = Date.now() - startedAt;
        if (elapsed < 0 || elapsed >= LATEST_START_MS) return;
        const outcome = await dispatchAppointmentChangeSms(admin, null).catch(() => "unavailable");
        if (outcome === "idle" || outcome === "unavailable") return;
      }
    });
  } catch {
    // Constraint: reminder accounting and lead recovery are independent of this queue.
  }
}
