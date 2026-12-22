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

type CardRead = ({ status: "ready" } & Connection) | { status: "form_needed" | "unavailable" | "unknown" };
export type FirstVisitCardStatus = CardRead["status"];

const SEVERAL_ROWS = "PGRST116";

async function readConnection(studioId: string): Promise<CardRead> {
  const admin = createAdminClient();
  const livemode = inferStripeLivemode();
  const [settings, template] = await Promise.all([
    admin.from("studio_payment_settings").select("stripe_account_id")
      .eq("studio_id", studioId).eq("stripe_livemode", livemode)
      .eq("stripe_account_status", "enabled").eq("stripe_charges_enabled", true).maybeSingle(),
    admin.from("consent_form_templates").select("id").eq("studio_id", studioId)
      .eq("is_live", true).eq("status", "active").eq("form_type", "card_authorization").maybeSingle(),
  ]);
  const severalForms = template.error?.code === SEVERAL_ROWS;
  if (settings.error || (template.error && !severalForms)) return { status: "unknown" };
  if (severalForms || !template.data) return { status: "form_needed" };
  const accountId = settings.data?.stripe_account_id;
  if (!accountId) return { status: "unavailable" };
  const route = await resolveStudioPlatform(studioId, "new_money", process.env, { accountId, livemode });
  if (!route.ok) return { status: route.reason === "read_failed" || route.reason === "invalid" ? "unknown" : "unavailable" };
  const key = resolveStripePublishableKey(route.platform);
  if (!key.ok || key.key.startsWith("pk_live_") !== livemode) return { status: "unavailable" };
  return { status: "ready", stripeAccountId: accountId, publishableKey: key.key };
}

export async function readFirstVisitCard(studioId: string): Promise<CardRead> {
  try { return await readConnection(studioId); } catch { return { status: "unknown" }; }
}

export async function isFirstVisitCardReady(studioId: string) {
  return (await readFirstVisitCard(studioId)).status === "ready";
}

export async function loadFirstVisitCardConfig(studioId: string): Promise<FirstVisitCardConfig> {
  try {
    const { data, error } = await createAdminClient().from("studios")
      .select("booking_card_policy").eq("id", studioId).single();
    const policy = data?.booking_card_policy;
    if (error || !["optional", "required", "disabled"].includes(policy)) return { kind: "unavailable", required: true };
    if (policy === "disabled") return { kind: "disabled" };
    const card = await readFirstVisitCard(studioId);
    return card.status === "ready"
      ? { kind: "ready", policy, stripeAccountId: card.stripeAccountId, publishableKey: card.publishableKey }
      : { kind: "unavailable", required: policy === "required" };
  } catch {
    return { kind: "unavailable", required: true };
  }
}
