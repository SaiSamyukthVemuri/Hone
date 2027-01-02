import type { ServiceMenuItem } from "@/lib/booking/format";
import { STAFF_BOOKABLE } from "@/lib/booking/staff-services";
import type { ProfileReadOptions } from "@/lib/clients/profile-pricing";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

const MENU_COLUMNS = "id, name, default_duration_minutes, modality, sort_order, staff_booking";

export async function getActiveServices(
  studioId: string,
  options: ProfileReadOptions,
): Promise<ServiceMenuItem[]> {
  const includePrices = options.includePrices === true;
  const supabase = await createClient();
  const services = supabase.from("services");
  const query = includePrices
    ? services.select(`${MENU_COLUMNS}, price_cents`)
    : services.select(MENU_COLUMNS);
  const { data, error } = await query
    .eq("studio_id", studioId)
    .or(STAFF_BOOKABLE)
    .order("sort_order", { ascending: true })
    .order("name");
  if (error) throw new Error(`Failed to load services: ${dbErrorCode(error)}`);
  if (!Array.isArray(data)) throw new Error("Failed to load services: unknown");
  return data.map((row) => {
    if (
      !row || typeof row !== "object" || typeof row.id !== "string" || !row.id ||
      typeof row.name !== "string" || !Number.isSafeInteger(row.default_duration_minutes) ||
      !Number.isSafeInteger(row.sort_order) || (row.modality !== null && typeof row.modality !== "string") ||
      (row.staff_booking !== null && row.staff_booking !== "enabled")
    ) throw new Error("Failed to load services: unknown");

    const price = includePrices ? ("price_cents" in row ? row.price_cents : undefined) : null;
    if (price !== null && (typeof price !== "number" || !Number.isSafeInteger(price))) {
      throw new Error("Failed to load services: unknown");
    }
    return {
      id: row.id,
      name: row.name,
      default_duration_minutes: row.default_duration_minutes,
      modality: row.modality,
      sort_order: row.sort_order,
      price_cents: price,
      staff_booking: row.staff_booking,
    };
  });
}
