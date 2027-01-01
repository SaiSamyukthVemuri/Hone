import "server-only";
import { createClient } from "@/lib/supabase/server";
import { parseStudioCountryView, type StudioCountryView } from "@/lib/billing/studio-country";

export async function loadStudioCountryView(studioId: string): Promise<StudioCountryView | null> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_studio_payment_country_display", { p_studio_id: studioId });
    if (error) return null;
    return parseStudioCountryView(Array.isArray(data) ? data[0] : data);
  } catch {
    return null;
  }
}
