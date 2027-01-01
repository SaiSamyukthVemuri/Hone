import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { resolveStudioPlatform } from "@/lib/stripe/studio-platform";
import { resolveStripePublishableKey } from "@/lib/stripe/publishable-key";

type Connection = { stripeAccountId: string; publishableKey: string };
export type FirstVisitCardConfig =
  | { kind: "disabled" }
  | { kind: "unavailable"; required: boolean }
  | ({ kind: "ready"; policy: "optional" | "required" } & Connection);

async function connection(studioId: string): Promise<Connection | null> {
  const admin = createAdminClient();
  const livemode = inferStripeLivemode();
  const [settings, template] = await Promise.all([
    admin.from("studio_payment_settings").select("stripe_account_id")
      .eq("studio_id", studioId).eq("stripe_livemode", livemode)
      .eq("stripe_account_status", "enabled").eq("stripe_charges_enabled", true).maybeSingle(),
    admin.from("consent_form_templates").select("id").eq("studio_id", studioId)
      .eq("is_live", true).eq("status", "active").eq("form_type", "card_authorization").maybeSingle(),
  ]);
  const accountId = settings.data?.stripe_account_id;
  if (settings.error || template.error || !template.data || !accountId) return null;
  const route = await resolveStudioPlatform(studioId, "new_money", process.env, { accountId, livemode });
  if (!route.ok) return null;
  const key = resolveStripePublishableKey(route.platform);
  if (!key.ok || key.key.startsWith("pk_live_") !== livemode) return null;
  return { stripeAccountId: accountId, publishableKey: key.key };
}

export async function isFirstVisitCardReady(studioId: string) {
  try { return Boolean(await connection(studioId)); } catch { return false; }
}

export async function loadFirstVisitCardConfig(studioId: string): Promise<FirstVisitCardConfig> {
  try {
    const { data, error } = await createAdminClient().from("studios")
      .select("booking_card_policy").eq("id", studioId).single();
    const policy = data?.booking_card_policy;
    if (error || !["optional", "required", "disabled"].includes(policy)) return { kind: "unavailable", required: true };
    if (policy === "disabled") return { kind: "disabled" };
    const credentials = await connection(studioId);
    return credentials ? { kind: "ready", policy, ...credentials } : { kind: "unavailable", required: policy === "required" };
  } catch {
    return { kind: "unavailable", required: true };
  }
}
