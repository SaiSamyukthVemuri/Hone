"use server";

import { revalidatePath } from "next/cache";
import { validDeskId, type DeskResult } from "@/lib/desk/booking";
import { requireReceptionistWithStudio } from "@/lib/desk/guard";
import { classifyDeskRecordError, deskRecordOutcome, isDeskPaymentMethod, parseDeskCheckout, type DeskCheckout } from "@/lib/desk/checkout";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";

const studioChanged = { ok: false, error: "Your selected studio changed. Reload the desk before continuing." } as const;
const unavailable = { ok: false, error: "Checkout is unavailable for this appointment right now." } as const;

// Security: studio comes from the session; the database re-checks membership and records its own quote.
export async function getDeskCheckoutAction(input: { studioId: string; appointmentId: string }): Promise<DeskResult<{ checkout: DeskCheckout }>> {
  const { studioId } = await requireReceptionistWithStudio();
  if (input?.studioId !== studioId) return studioChanged;
  if (!validDeskId(input.appointmentId)) return unavailable;
  try {
    const db = await createClient();
    const { data, error } = await db.rpc("receptionist_visit_checkout", { p_studio_id: studioId, p_appointment_id: input.appointmentId });
    if (error || !Array.isArray(data) || data.length !== 1) return unavailable;
    const checkout = parseDeskCheckout(data[0]);
    return checkout ? { ok: true, checkout } : unavailable;
  } catch {
    return unavailable;
  }
}

export async function recordDeskPaymentAction(input: {
  studioId: string; appointmentId: string; method: string; amountCents: number;
}): Promise<{ ok: boolean; code: string; message: string }> {
  const { studioId } = await requireReceptionistWithStudio();
  if (input?.studioId !== studioId) return { ok: false, code: "studio_changed", message: studioChanged.error };
  if (!validDeskId(input.appointmentId) || !isDeskPaymentMethod(input.method)
      || !Number.isInteger(input.amountCents) || input.amountCents < 0 || input.amountCents > 200000) {
    return { ok: false, code: "invalid_input", ...deskRecordOutcome("invalid_input") };
  }
  let code: string;
  try {
    const db = await createClient();
    const { data, error } = await db.rpc("receptionist_record_appointment_settlement", {
      p_studio_id: studioId, p_appointment_id: input.appointmentId, p_method: input.method,
      p_seen_amount_cents: input.amountCents, p_note: null, p_livemode: inferStripeLivemode(),
    });
    const row = Array.isArray(data) ? data[0] : data;
    code = error ? classifyDeskRecordError(error) : typeof row?.result === "string" ? row.result : "unavailable";
  } catch {
    code = "unavailable";
  }
  const outcome = deskRecordOutcome(code);
  if (outcome.ok) revalidatePath("/desk");
  return { code, ...outcome };
}
