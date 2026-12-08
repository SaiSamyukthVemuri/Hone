import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { taxCardRows, type StudioTaxRow, type TaxCardRow } from "@/lib/billing/tax/settings-card";

export const STUDIO_TAXES_ROLLOUT_KEY = "studio_taxes";

export async function studioTaxesEnabled(studioId: string): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient().rpc("platform_rollout_enabled_for", {
      p_key: STUDIO_TAXES_ROLLOUT_KEY,
      p_studio: studioId,
    });
    return !error && data === true;
  } catch {
    return false;
  }
}

export async function loadTaxCardRows(input: {
  practitioner: { role: string | null };
  studio: { id: string; timezone: string };
  now?: Date;
}): Promise<TaxCardRow[] | null> {
  const { practitioner, studio, now = new Date() } = input;
  if (practitioner.role !== "owner") return null;
  try {
    if (!(await studioTaxesEnabled(studio.id))) return null;
    const supabase = await createClient();
    const { data, error: readError } = await supabase
      .from("studio_taxes")
      .select("id, label, rate_milli_pct, effective_from, effective_to")
      .eq("studio_id", studio.id)
      .order("effective_from");
    if (readError || !data) return null;
    return taxCardRows(data as StudioTaxRow[], now, studio.timezone);
  } catch {
    return null;
  }
}
