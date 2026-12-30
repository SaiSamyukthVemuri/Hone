import type { ServiceMenuItem } from "@/lib/booking/format";
import type { ProfileReadOptions } from "@/lib/clients/profile-pricing";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";

const MENU_COLUMNS = "id, name, default_duration_minutes, modality, sort_order";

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
    .eq("active", true)
    .order("sort_order", { ascending: true })
    .order("name");
  if (error) throw new Error(`Failed to load services: ${dbErrorCode(error)}`);
  if (!Array.isArray(data)) throw new Error("Failed to load services: unknown");
  return data.map((row) => ({
    id: row.id,
    name: row.name,
    default_duration_minutes: row.default_duration_minutes,
    modality: row.modality,
    sort_order: row.sort_order,
    price_cents: includePrices && "price_cents" in row ? row.price_cents : null,
  }));
}
