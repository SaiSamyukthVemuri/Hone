import { STAFF_BOOKABLE } from "@/lib/booking/staff-services";
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { taxCardRows, type StudioTaxRow, type TaxCardRow } from "@/lib/billing/tax/settings-card";
import { serviceTaxRows, type ServiceChoiceRow, type ServiceRow, type ServiceTaxRow } from "@/lib/billing/tax/service-choice";

export type TaxSettingsView = { version: number; registration: string | null; collection: "on" | "off"; rows: TaxCardRow[]; services: ServiceTaxRow[] };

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
}): Promise<TaxSettingsView | null> {
  const { practitioner, studio, now = new Date() } = input;
  if (practitioner.role !== "owner") return null;
  try {
    if (!(await studioTaxesEnabled(studio.id))) return null;
    const supabase = await createClient();
    const [settings, taxes, services, choices] = await Promise.all([
      supabase.from("studio_tax_settings").select("collection, version, registration_number").eq("studio_id", studio.id)
        .order("version", { ascending: false }).limit(1),
      supabase.from("studio_taxes").select("id, label, rate_milli_pct, effective_from, effective_to").eq("studio_id", studio.id).order("effective_from"),
      supabase.from("services").select("id, name, price_cents").eq("studio_id", studio.id).or(STAFF_BOOKABLE).order("sort_order"),
      supabase.from("studio_tax_services").select("service_id, choice, studio_tax_id").eq("studio_id", studio.id),
    ]);
    if (taxes.error || !taxes.data || services.error || !services.data || choices.error || !choices.data) return null;
    if (settings.error || !settings.data) return null;
    const collection = settings.data.length === 0 ? "off" : settings.data[0]?.collection;
    if (collection !== "on" && collection !== "off") return null;
    const taxRows = taxes.data as StudioTaxRow[];
    return {
      collection,
      version: settings.data[0]?.version ?? 0,
      registration: settings.data[0]?.registration_number ?? null,
      rows: taxCardRows(taxRows, now, studio.timezone),
      services: serviceTaxRows(services.data as ServiceRow[], choices.data as ServiceChoiceRow[], taxRows, now, studio.timezone),
    };
  } catch {
    return null;
  }
}
