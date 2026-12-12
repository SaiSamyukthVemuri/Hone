"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { parseRatePercent } from "@/lib/billing/tax/engine";
import { isCalendarDate, studioYesterday } from "@/lib/billing/tax/settings-card";
import { studioTaxesEnabled } from "@/lib/billing/tax/settings-card-server";

export type TaxActionResult = { ok: true } | { ok: false; error: string };

const TRY_AGAIN = "We couldn't save the tax. Please try again.";
const CONFIRM_RATE = "Confirm this rate with your accountant, then tick the box.";

async function ownerStudio(): Promise<{ id: string; timezone: string } | { error: string }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { error: "Only the studio owner can change taxes." };
  if (!(await studioTaxesEnabled(studio.id))) return { error: "Taxes are not available for this studio yet." };
  return { id: studio.id, timezone: studio.timezone };
}

function text(formData: FormData, key: string): string {
  const v = formData.get(key);
  return typeof v === "string" ? v.trim() : "";
}

function firstRow(data: unknown): Record<string, unknown> | null {
  const row = Array.isArray(data) ? data[0] : data;
  return row && typeof row === "object" ? (row as Record<string, unknown>) : null;
}

export async function createStudioTaxAction(formData: FormData): Promise<TaxActionResult> {
  const studio = await ownerStudio();
  if ("error" in studio) return { ok: false, error: studio.error };

  const label = text(formData, "label");
  if (label.length < 1 || label.length > 50) return { ok: false, error: "Enter a tax name of up to 50 characters." };
  const rate = parseRatePercent(text(formData, "rate"));
  if (!rate.ok) return { ok: false, error: "Enter a rate between 0.001% and 30%, with up to three decimals." };
  const effectiveFrom = text(formData, "effective_from");
  if (!isCalendarDate(effectiveFrom)) return { ok: false, error: "Enter the date the tax starts." };
  if (formData.get("rate_confirmed") !== "on") return { ok: false, error: CONFIRM_RATE };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("create_studio_tax", {
      p_studio_id: studio.id,
      p_label: label,
      p_rate_milli_pct: rate.value,
      p_effective_from: effectiveFrom,
      p_rate_confirmed: true,
    });
    const result = firstRow(data)?.result;
    if (!error && result === "not_confirmed") return { ok: false, error: CONFIRM_RATE };
    if (error || result !== "created") return { ok: false, error: TRY_AGAIN };
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
  revalidatePath("/settings/payments/setup");
  return { ok: true };
}

export async function endStudioTaxAction(formData: FormData): Promise<TaxActionResult> {
  const studio = await ownerStudio();
  if ("error" in studio) return { ok: false, error: studio.error };

  const taxId = text(formData, "studio_tax_id");
  if (!taxId) return { ok: false, error: TRY_AGAIN };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("end_studio_tax", {
      p_studio_id: studio.id,
      p_studio_tax_id: taxId,
      p_effective_to: studioYesterday(new Date(), studio.timezone),
    });
    const result = error ? null : firstRow(data)?.result;
    if (result === "invalid_input") return { ok: false, error: "A tax can be ended only after its start date." };
    if (result !== "ended") return { ok: false, error: TRY_AGAIN };
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
  revalidatePath("/settings/payments/setup");
  return { ok: true };
}

const IN_USE = "A service still uses this tax. Change that service first.";

async function servicesUsingTax(supabase: Awaited<ReturnType<typeof createClient>>, studioId: string, taxId: string): Promise<string | null> {
  try {
    const uses = await supabase.from("studio_tax_services").select("service_id").eq("studio_id", studioId).eq("studio_tax_id", taxId);
    const ids = (uses.data ?? []).map((row: { service_id: string }) => row.service_id);
    if (uses.error || ids.length === 0) return null;
    const services = await supabase.from("services").select("name, active").eq("studio_id", studioId).in("id", ids);
    const rows = (services.data ?? []) as Array<{ name: string; active: boolean }>;
    if (services.error || rows.length === 0) return null;
    const names = rows.map((s) => (s.active ? s.name : `${s.name} (hidden from booking)`)).join(", ");
    const change = rows.length === 1 ? "Change that service's tax first." : "Change those services' tax first.";
    const inactive = rows.some((s) => !s.active) ? " To change a hidden service, choose Show in booking in Settings → Services first." : "";
    return `Still used by ${names}. ${change}${inactive}`;
  } catch {
    return null;
  }
}

export async function withdrawStudioTaxAction(formData: FormData): Promise<TaxActionResult> {
  const studio = await ownerStudio();
  if ("error" in studio) return { ok: false, error: studio.error };

  const taxId = text(formData, "studio_tax_id");
  if (!taxId) return { ok: false, error: TRY_AGAIN };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("withdraw_studio_tax", { p_studio_id: studio.id, p_studio_tax_id: taxId });
    const result = error ? null : firstRow(data)?.result;
    if (result === "started") return { ok: false, error: "This tax has already started. End it instead." };
    if (result === "in_use") return { ok: false, error: (await servicesUsingTax(supabase, studio.id, taxId)) ?? IN_USE };
    if (result !== "withdrawn") return { ok: false, error: TRY_AGAIN };
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
  revalidatePath("/settings/payments/setup");
  return { ok: true };
}

export async function setServiceTaxAction(formData: FormData): Promise<TaxActionResult> {
  const studio = await ownerStudio();
  if ("error" in studio) return { ok: false, error: studio.error };

  const serviceId = text(formData, "service_id");
  if (!serviceId) return { ok: false, error: TRY_AGAIN };
  const picked = text(formData, "studio_tax_id");
  if (!picked) return { ok: false, error: TRY_AGAIN };
  const taxId = picked === "exempt" ? null : picked;

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_studio_tax_service_choice", {
      p_studio_id: studio.id,
      p_service_id: serviceId,
      p_choice: taxId ? "named_tax" : "exempt",
      p_studio_tax_id: taxId,
      p_pricing_mode: taxId ? "exclusive" : null,
    });
    const result = error ? null : firstRow(data)?.result;
    if (result === "tax_ended") return { ok: false, error: "That tax has ended. Choose another." };
    if (result !== "saved") return { ok: false, error: TRY_AGAIN };
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
  revalidatePath("/settings/payments/setup");
  return { ok: true };
}
