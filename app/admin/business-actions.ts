"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { logAdminAction } from "@/lib/audit/admin-actions";
import { compareMoneyWithStripe } from "@/lib/admin/business/record";
import { buildSample, sampleRows } from "@/lib/admin/business/sample";
import { SAMPLE_COOKIE } from "@/lib/admin/business/sample-switch";
import { dbErrorCode } from "@/lib/logging/error-class";
import { onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { billingKeySet } from "@/lib/subscriptions/tax-admin";
import { createAdminClient } from "@/lib/supabase/admin-server";

const ONLY_KAPPA = "The sample data exists only on the Kappa test site.";
export type BusinessActionState = { ok: boolean; message: string } | null;

export async function showSampleAction(form: FormData): Promise<void> {
  await requirePlatformAdmin();
  if (!onSyntheticKappa()) return;
  (await cookies()).set(SAMPLE_COOKIE, form.get("sample") === "off" ? "off" : "on", { path: "/admin", httpOnly: true, sameSite: "lax", secure: true, maxAge: 60 * 60 * 24 * 90 });
  revalidatePath("/admin", "layout");
}

async function changeSample(action: "load" | "remove"): Promise<BusinessActionState> {
  const user = await requirePlatformAdmin();
  if (!onSyntheticKappa()) return { ok: false, message: ONLY_KAPPA };
  const admin = createAdminClient();
  const { data, error } = action === "load" ? await admin.rpc("load_hone_sample", { p_rows: sampleRows(buildSample()) }) : await admin.rpc("remove_hone_sample");
  await logAdminAction({ actorUserId: user.id, actorEmail: user.email, targetType: "sample_data", action: `sample_data_${action}`, outcome: error ? "failed" : "succeeded", metadata: error ? { code: dbErrorCode(error) } : { rows: Number(data) } });
  if (error) return { ok: false, message: `The sample data could not be ${action === "load" ? "loaded" : "removed"}. Nothing changed. Try again.` };
  revalidatePath("/admin", "layout");
  return { ok: true, message: action === "load" ? "The sample data is loaded." : "The sample data is removed." };
}
export async function loadSampleAction(): Promise<BusinessActionState> { return changeSample("load"); }
export async function removeSampleAction(): Promise<BusinessActionState> { return changeSample("remove"); }

export async function compareWithStripeAction(): Promise<BusinessActionState> {
  const user = await requirePlatformAdmin();
  if (!billingKeySet()) return { ok: false, message: "Hone has no Stripe key for its subscriptions here." };
  const result = await compareMoneyWithStripe(createAdminClient(), createBillingStripeClient(process.env), process.env);
  await logAdminAction({ actorUserId: user.id, actorEmail: user.email, targetType: "hone_money", action: "hone_money_compared", outcome: result.ok ? "succeeded" : "failed", metadata: { added: result.added } });
  revalidatePath("/admin", "layout");
  if (!result.ok) return { ok: false, message: "The comparison with Stripe did not finish. What was read is kept. Try again." };
  return { ok: true, message: result.added === 0 ? "Hone's record agrees with Stripe." : `${result.added} missing records added from Stripe.` };
}
