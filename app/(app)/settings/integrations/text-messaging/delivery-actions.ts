"use server";

import { deliveryPage, validDeliveryCursor, type DeliveryCursor, type DeliveryPage } from "@/lib/sms/owner-delivery-history";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

export async function readOwnerDeliveryHistory(
  expectedStudioId: string, attention: boolean, before: DeliveryCursor | null,
): Promise<DeliveryPage | null> {
  if (typeof attention !== "boolean" || (before !== null && !validDeliveryCursor(before))) return null;
  try {
    const { practitioner, studio } = await getCurrentPractitionerWithStudio();
    if (studio.id !== expectedStudioId || practitioner.studio_id !== studio.id || practitioner.active !== true ||
        practitioner.role !== "owner" || !practitioner.user_id) return null;
    const session = await createClient();
    const { data, error } = await session.rpc("owner_delivery_history", {
      p_studio_id: studio.id, p_attention: attention, p_before: before?.at ?? null, p_tie: before?.key ?? null,
    });
    return error === null ? deliveryPage(data, attention, before) : null;
  } catch {
    return null;
  }
}
