"use server";

import { revalidatePath } from "next/cache";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createProvisioningStore } from "@/lib/sms/provisioning-store";
import { fakeSmsProvisioningProvider, twilioCampaignStatusReader, twilioProvisioningProvider } from "@/lib/sms/provider";
import {
  pickerConnect,
  pickerProviderKind,
  pickerSearch,
  pickerSelect,
  type PickerContext,
} from "@/lib/sms/sender-picker";
import { pickerMessage, type PickerActionState } from "@/lib/sms/sender-picker-copy";
import { syncStudioCampaignBinding } from "@/lib/sms/campaign-binding-sync";

// HON-93 (e): the owner selects a new sending number or connects one the studio already holds. Owner-only here AND in the database
// (0191's claim re-derives the role from the signed-in user). The provider is the one this deployment allows (lib/sms/sender-picker.ts),
// and null means "not switched on": nothing is claimed. The service-role client exists only inside these actions, for 0191's
// service_role-only commands; it is never returned or passed to the page.

async function context(): Promise<PickerContext | PickerActionState> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.user_id) {
    return { ok: false, message: pickerMessage({ ok: false, reason: "not_owner" }) };
  }
  const kind = pickerProviderKind(process.env);
  return {
    actor: { role: practitioner.role, userId: practitioner.user_id, studioId: studio.id, studioName: studio.name },
    env: process.env,
    provider: kind === "live" ? twilioProvisioningProvider : kind === "fake" ? fakeSmsProvisioningProvider() : null,
    store: createProvisioningStore(createAdminClient()),
  };
}

const text = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
};

/** Exactly "yes" for each statement; anything else is no consent (the server refuses with consent_required). */
const consent = (form: FormData) => ({
  testText: text(form, "consentTestText") === "yes",
  clientsOptIn: text(form, "consentClientsOptIn") === "yes",
});

/**
 * HON-93 slice 3 (b): one carrier-approval check right after a number is set up, so the page can say "waiting for carrier approval"
 * at once instead of after the daily sweep. LIVE provider only: the fake would record "no campaign". Best effort: the owner's action has
 * already succeeded, and a failed check writes nothing and raises its own ops alert, so nothing here may fail the action.
 */
async function checkCampaignAfterSetup(studioId: string): Promise<void> {
  if (pickerProviderKind(process.env) !== "live") return;
  try {
    await syncStudioCampaignBinding({ admin: createAdminClient(), provider: twilioCampaignStatusReader, studioId });
  } catch {
    // The daily sweep checks again.
  }
}

export async function searchSenderNumbersAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const out = await pickerSearch(ctx, { country: text(form, "country"), areaCode: text(form, "areaCode").trim() || null });
  if (!out.ok) return { ok: false, message: pickerMessage(out) };
  return {
    ok: true,
    message: out.candidates.length ? null : "No numbers are available for that area code. Try another.",
    candidates: out.candidates.map((c) => ({ phoneNumber: c.phoneNumber, formatted: c.formatted, locality: c.locality, region: c.region })),
    country: text(form, "country").trim().toUpperCase(),
    areaCode: text(form, "areaCode").trim() || null,
  };
}

export async function selectSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const out = await pickerSelect(ctx, {
    country: text(form, "country"),
    areaCode: text(form, "areaCode").trim() || null,
    phoneNumber: text(form, "phoneNumber"),
    testDestination: text(form, "testDestination"),
    consent: consent(form),
  });
  if (out.ok) await checkCampaignAfterSetup(ctx.actor.studioId);
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok, message: pickerMessage(out) };
}

export async function connectSenderNumberAction(_prev: PickerActionState, form: FormData): Promise<PickerActionState> {
  const ctx = await context();
  if (!("actor" in ctx)) return ctx;
  const out = await pickerConnect(ctx, {
    country: text(form, "country"),
    phoneNumber: text(form, "phoneNumber"),
    messagingServiceSid: text(form, "messagingServiceSid"),
    testDestination: text(form, "testDestination"),
    consent: consent(form),
  });
  if (out.ok) await checkCampaignAfterSetup(ctx.actor.studioId);
  revalidatePath("/settings/integrations/text-messaging");
  return { ok: out.ok, message: pickerMessage(out) };
}
