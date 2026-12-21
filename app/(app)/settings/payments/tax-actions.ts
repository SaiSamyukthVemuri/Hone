"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { parseRatePercent } from "@/lib/billing/tax/engine";
import { isCalendarDate, studioYesterday } from "@/lib/billing/tax/settings-card";
import { studioTaxesEnabled } from "@/lib/billing/tax/settings-card-server";
import { EXEMPT, parseDraft, RATES_CONFIRM_ERROR, rateErrors, rateRef, type TaxSetupDraft } from "@/lib/billing/tax/setup-draft";

export type TaxActionResult = { ok: true } | { ok: false; error: string; fix?: "country" };

const TRY_AGAIN = "We couldn't save the tax. Please try again.";
const SETTINGS_CHANGED = "Tax settings have changed. Refresh and review them before continuing.";
const CONFIRM_RATE = "Confirm that the rate is correct before saving.";
const COUNTRY_FIRST = "Set your studio's country and currency before you turn on tax collection.";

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

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function createTax(studioId: string, input: { label: string; rateMilliPct: number; effectiveFrom: string }, client?: Supabase): Promise<{ id: string } | { error: string }> {
  try {
    const supabase = client ?? (await createClient());
    const { data, error } = await supabase.rpc("create_studio_tax", {
      p_studio_id: studioId,
      p_label: input.label,
      p_rate_milli_pct: input.rateMilliPct,
      p_effective_from: input.effectiveFrom,
      p_rate_confirmed: true,
    });
    const row = firstRow(data);
    if (!error && row?.result === "not_confirmed") return { error: CONFIRM_RATE };
    if (error || row?.result !== "created" || typeof row.studio_tax_id !== "string") return { error: TRY_AGAIN };
    return { id: row.studio_tax_id };
  } catch {
    return { error: TRY_AGAIN };
  }
}

async function setServiceChoice(studioId: string, serviceId: string, taxId: string | null, client?: Supabase): Promise<string | null> {
  try {
    const supabase = client ?? (await createClient());
    const { data, error } = await supabase.rpc("set_studio_tax_service_choice", {
      p_studio_id: studioId,
      p_service_id: serviceId,
      p_choice: taxId ? "named_tax" : "exempt",
      p_studio_tax_id: taxId,
      p_pricing_mode: taxId ? "exclusive" : null,
    });
    const result = error ? null : firstRow(data)?.result;
    if (result === "tax_ended") return "That tax has ended. Choose another.";
    return result === "saved" ? null : TRY_AGAIN;
  } catch {
    return TRY_AGAIN;
  }
}

type Refusal = { error: string; fix?: "country" };

type SetupChoice = { service_id: string; choice: "exempt" | "named_tax"; studio_tax_id: string | null };

async function confirmTaxSetup(studioId: string, version: number, registration: string, choices: SetupChoice[], client: Supabase): Promise<Refusal | null> {
  try {
    const { data, error } = await client.rpc("confirm_studio_tax_setup", {
      p_studio_id: studioId, p_expected_version: version, p_choices: choices,
      p_registration_number: registration || null, p_accept_responsibility: true,
    });
    const result = firstRow(data)?.result;
    if (error) return { error: TRY_AGAIN };
    if (result === "stale") return { error: SETTINGS_CHANGED };
    if (result === "tax_ended") return { error: "That tax has ended. Choose another." };
    if (result === "not_found") return { error: SETTINGS_CHANGED };
    if (result === "invalid_input") return { error: "Check the registration number or leave it blank." };
    if (result === "services_undecided") return { error: "Choose a rate or Exempt for every active service." };
    if (result === "no_taxed_service") return { error: "Assign a current or scheduled tax to an active service." };
    if (result === "jurisdiction_missing") return { error: COUNTRY_FIRST, fix: "country" };
    if (result !== "on") return { error: "Collection could not be enabled. Review the studio’s payment and tax settings." };
    return null;
  } catch {
    return { error: "Refresh to check the current collection status before trying again." };
  }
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

  const created = await createTax(studio.id, { label, rateMilliPct: rate.value, effectiveFrom });
  if ("error" in created) return { ok: false, error: created.error };
  revalidatePath("/settings/payments/taxes");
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
  revalidatePath("/settings/payments/taxes");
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
  revalidatePath("/settings/payments/taxes");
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

  const refused = await setServiceChoice(studio.id, serviceId, taxId);
  if (refused) return { ok: false, error: refused };
  revalidatePath("/settings/payments/taxes");
  return { ok: true };
}

export async function disableTaxCollectionAction(formData: FormData): Promise<TaxActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: "Only the studio owner can change taxes." };
  const expected = text(formData, "version");
  if (!/^[1-9][0-9]{0,8}$/.test(expected) || formData.get("disable") !== "on") {
    return { ok: false, error: "Confirm that you want to stop collecting tax." };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_studio_tax_collection", {
      p_studio_id: studio.id, p_expected_version: Number(expected), p_on: false,
    });
    if (error || firstRow(data)?.result !== "off") return { ok: false, error: "Refresh to check the current tax settings." };
  } catch {
    return { ok: false, error: "Refresh to check the current tax settings." };
  }
  revalidatePath("/settings/payments/taxes");
  return { ok: true };
}

export type TaxSetupResult = { ok: true } | { ok: false; error: string; fix?: "country"; created: Record<string, string> };

export async function enableTaxesFromSetupAction(input: { draft: unknown; version: number; responsibility: boolean }): Promise<TaxSetupResult> {
  const created: Record<string, string> = {};
  const refuse = (error: string, fix?: "country"): TaxSetupResult => ({ ok: false, error, ...(fix ? { fix } : {}), created });
  const studio = await ownerStudio();
  if ("error" in studio) return refuse(studio.error);
  if (input.responsibility !== true) return refuse("Confirm your tax responsibilities to continue.");
  if (!Number.isInteger(input.version) || input.version < 0) return refuse("Reload your tax settings.");
  const draft: TaxSetupDraft | null = parseDraft(input.draft);
  if (!draft) return refuse(TRY_AGAIN);
  const errors = rateErrors(draft, null);
  if (errors.confirm) return refuse(RATES_CONFIRM_ERROR);
  if (Object.keys(errors).length > 0) return refuse(errors.registration ?? "Check the tax rates before you continue.");
  const refs = new Set(draft.rates.map(rateRef));
  if (Object.values(draft.assignments).some((ref) => ref !== EXEMPT && !refs.has(ref))) return refuse(TRY_AGAIN);

  const supabase = await createClient();
  const current = await supabase.from("studio_tax_settings").select("collection, version").eq("studio_id", studio.id)
    .order("version", { ascending: false }).limit(1);
  if (current.error || !Array.isArray(current.data)) return refuse(TRY_AGAIN);
  const latest = current.data[0] as { collection?: unknown; version?: unknown } | undefined;
  if ((latest?.version ?? 0) !== input.version || (latest !== undefined && latest.collection !== "off")) return refuse(SETTINGS_CHANGED);
  for (const rate of draft.rates) {
    if (rate.kind !== "new") continue;
    const rateMilliPct = parseRatePercent(rate.ratePercent);
    if (!rateMilliPct.ok) return refuse(TRY_AGAIN);
    const saved = await createTax(studio.id, { label: rate.label.trim(), rateMilliPct: rateMilliPct.value, effectiveFrom: rate.effectiveFrom }, supabase);
    if ("error" in saved) return refuse(saved.error);
    created[rate.key] = saved.id;
  }
  const choices: SetupChoice[] = Object.entries(draft.assignments).map(([serviceId, ref]) =>
    ref === EXEMPT
      ? { service_id: serviceId, choice: "exempt", studio_tax_id: null }
      : { service_id: serviceId, choice: "named_tax", studio_tax_id: created[ref] ?? ref });
  const refused = await confirmTaxSetup(studio.id, input.version, draft.registration.trim(), choices, supabase);
  if (refused) return refuse(refused.error, refused.fix);
  revalidatePath("/settings/payments/taxes");
  return { ok: true };
}
