import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { dbErrorCode, stripeErrorFields } from "@/lib/logging/error-class";
import type { createBillingStripeClient } from "@/lib/subscriptions/billing-client";
import { isBillingLive, matchesBillingMode } from "@/lib/subscriptions/billing-mode";
import type { MoneyFact } from "@/lib/subscriptions/money-facts";
import { PLANS } from "@/lib/subscriptions/plans";

type Admin = SupabaseClient;
type Client = ReturnType<typeof createBillingStripeClient>;
const PRICES = { solo: PLANS.solo.unitAmount, studio: PLANS.studio.unitAmount };
const OVERLAP_MS = 120 * 86_400_000;
export const FIRST_MONEY = "2025-10-01T00:00:00.000Z";

async function saveFacts(admin: Admin, live: boolean, facts: MoneyFact[]): Promise<number> {
  if (facts.length === 0) return 0;
  const { data, error } = await admin.rpc("record_hone_money", { p_live: live, p_entries: facts });
  if (error) throw error;
  return Number(data ?? 0);
}
async function syncChanges(admin: Admin): Promise<void> {
  const { error } = await admin.rpc("sync_hone_subscription_changes", { p_prices: PRICES });
  if (error) throw error;
}

async function noteGap(admin: () => Admin, live: boolean, reason: string): Promise<void> {
  const now = new Date().toISOString();
  try {
    const client = admin();
    const { error } = await client.from("hone_money_syncs").insert({ live, covers_from: now, covers_to: now, ok: false, added: 0, reason });
    if (error) throw error;
  } catch (error) {
    console.error(JSON.stringify({ event: "admin_money_gap_not_noted", reason: dbErrorCode(error), timestamp: now }));
  }
}

type BillingEvent = ReturnType<Client["constructEvent"]>;
// Security: checks the signature again; an event of another account or the other mode is never kept.
export function ownBillingEvent(client: Pick<Client, "constructEvent">, raw: string, signature: string, env: Readonly<Record<string, string | undefined>>): BillingEvent | null {
  const event = client.constructEvent(raw, signature);
  return matchesBillingMode(env, event.livemode) && (!event.account || event.account === env.HONE_BILLING_ACCOUNT_ID) ? event : null;
}

// Constraint: never throws, so it cannot change the answer that Stripe gets for a payment.
export async function recordBillingEvent(
  admin: () => Admin, client: Pick<Client, "moneyFacts">, event: BillingEvent,
): Promise<void> {
  try {
    await saveFacts(admin(), event.livemode, await client.moneyFacts(event));
    await syncChanges(admin());
  } catch (error) {
    console.error(JSON.stringify({ event: "admin_money_record_failed", reason: dbErrorCode(error), ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
    await noteGap(admin, event.livemode, dbErrorCode(error));
  }
}

export type MoneySync = { ok: boolean; added: number };
export async function compareMoneyWithStripe(admin: Admin, client: Pick<Client, "moneySince">, env: Readonly<Record<string, string | undefined>>): Promise<MoneySync> {
  const live = isBillingLive(env);
  const started = new Date();
  let added = 0;
  let reason: string | null = null;
  let from = FIRST_MONEY;
  try {
    const last = await admin.from("hone_money_syncs").select("covers_to").eq("live", live).eq("ok", true).order("id", { ascending: false }).limit(1);
    if (last.error) throw last.error;
    const before = last.data[0]?.covers_to as string | undefined;
    if (before) from = new Date(Math.max(Date.parse(FIRST_MONEY), Date.parse(before) - OVERLAP_MS)).toISOString();
    await client.moneySince(Math.floor(Date.parse(from) / 1000), async (facts) => { added += await saveFacts(admin, live, facts); });
    await syncChanges(admin);
  } catch (error) {
    reason = dbErrorCode(error);
    console.error(JSON.stringify({ event: "admin_money_compare_failed", reason, ...stripeErrorFields(error), timestamp: new Date().toISOString() }));
  }
  const { error } = await admin.from("hone_money_syncs").insert({ live, covers_from: from, covers_to: started.toISOString(), ok: reason === null, added, reason });
  return { ok: reason === null && !error, added };
}
