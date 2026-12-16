"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { recordOpsAlertDurably } from "@/lib/ops/alerts";
import type { StudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction";
import {
  COUNTRY_CURRENCY_PATH,
  COUNTRY_REFUSALS,
  countryLabel,
  jurisdictionFor,
  parseCountry,
  parseOwnerCountryResult,
  SAVE_FAILED,
  SUPPORT_CONTACT,
  SUPPORT_NOTIFIED,
  type CountryFix,
} from "@/lib/billing/studio-country";

export type CountryActionResult =
  | { ok: true; saved: StudioPaymentJurisdiction }
  | { ok: false; error: string; fix?: CountryFix };

// Security: the studio comes from the session, never the form; 0500 checks the owner again before any write.
export async function saveStudioCountryAction(formData: FormData): Promise<CountryActionResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, error: COUNTRY_REFUSALS.not_owner.message("") };

  const country = parseCountry(formData.get("country"));
  const shown = formData.get("expected_country");
  const expected = shown === "" ? null : parseCountry(shown);
  if (!country || (shown !== "" && !expected)) return { ok: false, error: COUNTRY_REFUSALS.invalid_input.message("") };

  let result;
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_studio_payment_country_as_owner", {
      p_studio_id: studio.id,
      p_expected_country: expected,
      p_payment_country: country,
      p_prices_confirmed: formData.get("prices_confirmed") === "on",
    });
    const row = Array.isArray(data) ? data[0] : data;
    result = error ? null : parseOwnerCountryResult((row as { out_result?: unknown } | null)?.out_result);
  } catch {
    result = null;
  }
  if (!result) return { ok: false, error: SAVE_FAILED };

  if (result === "initialized" || result === "changed" || result === "unchanged") {
    for (const path of [COUNTRY_CURRENCY_PATH, "/settings/payments/taxes", "/settings/payments/setup", "/settings/payments/fees"]) {
      revalidatePath(path);
    }
    return { ok: true, saved: jurisdictionFor(country) };
  }

  const refusal = COUNTRY_REFUSALS[result];
  let error = refusal.message(countryLabel(country));
  if (refusal.support) {
    const flagged = await recordOpsAlertDurably({
      severity: "warning",
      event: "studio_country_needs_support",
      message: "An owner's country and currency choice was refused and needs Hone support.",
      studioId: studio.id,
      route: COUNTRY_CURRENCY_PATH,
      safeDetails: { result, chosen_country: country },
    });
    error = `${error} ${flagged ? SUPPORT_NOTIFIED : SUPPORT_CONTACT}`;
  }
  return refusal.fix ? { ok: false, error, fix: refusal.fix } : { ok: false, error };
}
