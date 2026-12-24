import "server-only";
import { fetchAllRows } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { parsePlanKey, type PlanKey } from "@/lib/subscriptions/plans";
import type { createAdminClient } from "@/lib/supabase/admin-server";

type Admin = ReturnType<typeof createAdminClient>;

export type SubscriptionStatus = "active" | "canceling" | "past_due" | "paused" | "canceled";
export type StudioSubscription = {
  studioId: string;
  plan: PlanKey;
  status: SubscriptionStatus;
  pending: PlanKey | "cancel" | "resume" | null;
  cancelAt: string | null;
  canceledAt: string | null;
  unpaidSince: string | null;
  unpaidInvoice: string | null;
  writtenOff: boolean;
  decides: boolean;
  customer: string;
  subscription: string;
};
export type HeldPurchase = { id: string; heldAt: string; reason: string; plan: PlanKey | null; studioName: string; ownerEmail: string; targetStudioId: string | null; customer: string; subscription: string };
export type StudioFacts = { lastActivityAt: string | null; newWorkStopsAt: string | null };

const STATUSES: readonly string[] = ["active", "canceling", "past_due", "paused", "canceled"];

function failed(read: string, reason: string): null {
  console.error(JSON.stringify({ event: "admin_console_read_failed", read, reason, timestamp: new Date().toISOString() }));
  return null;
}

// Constraint: every reader answers null when it could not read all of it, so a page never counts half a list.
async function readAll<Row>(admin: Admin, command: "hone_admin_subscriptions" | "hone_admin_held_purchases" | "hone_admin_studio_facts", args: Record<string, unknown>, key: keyof Row & string): Promise<Row[] | null> {
  try {
    const ask = () => command === "hone_admin_subscriptions" ? admin.rpc("hone_admin_subscriptions", args)
      : command === "hone_admin_held_purchases" ? admin.rpc("hone_admin_held_purchases")
      : admin.rpc("hone_admin_studio_facts", args);
    const { data, error } = await fetchAllRows<Row>(async (from, to) => {
      const page = await ask().order(key).range(from, to);
      return { data: page.data as Row[] | null, error: page.error };
    }, { rowKey: (row) => String(row[key]) });
    return data ?? failed(command, dbErrorCode(error));
  } catch (error) {
    return failed(command, dbErrorCode(error));
  }
}

type SubscriptionRow = {
  studio_id: string; plan: string; status: string; pending: string | null; cancel_at: string | null; canceled_at: string | null;
  unpaid_since: string | null; unpaid_invoice: string | null; written_off: boolean; decides: boolean; customer_id: string; subscription_id: string;
};
export async function readSubscriptions(admin: Admin, studioId: string | null = null): Promise<StudioSubscription[] | null> {
  const rows = await readAll<SubscriptionRow>(admin, "hone_admin_subscriptions", { p_studio: studioId }, "studio_id");
  const known = rows?.map((row): StudioSubscription | null => {
    const plan = parsePlanKey(row.plan);
    return plan && STATUSES.includes(row.status) ? {
      studioId: row.studio_id, plan, status: row.status as SubscriptionStatus, pending: row.pending as StudioSubscription["pending"],
      cancelAt: row.cancel_at, canceledAt: row.canceled_at, unpaidSince: row.unpaid_since, unpaidInvoice: row.unpaid_invoice,
      writtenOff: row.written_off, decides: row.decides, customer: row.customer_id, subscription: row.subscription_id,
    } : null;
  });
  return known && known.every((row) => row !== null) ? known : null;
}

type HeldRow = { attempt_id: string; held_at: string; reason: string; plan: string; studio_name: string; owner_email: string; target_studio_id: string | null; customer_id: string; subscription_id: string };
export async function readHeldPurchases(admin: Admin): Promise<HeldPurchase[] | null> {
  const rows = await readAll<HeldRow>(admin, "hone_admin_held_purchases", {}, "attempt_id");
  return rows && rows.map((row) => ({
    id: row.attempt_id, heldAt: row.held_at, reason: row.reason, plan: parsePlanKey(row.plan), studioName: row.studio_name, ownerEmail: row.owner_email,
    targetStudioId: row.target_studio_id, customer: row.customer_id, subscription: row.subscription_id,
  })).sort((a, b) => a.heldAt.localeCompare(b.heldAt));
}

type FactsRow = { studio_id: string; last_activity_at: string | null; new_work_stops_at: string | null };
export async function readStudioFacts(admin: Admin, studioId: string | null = null): Promise<Map<string, StudioFacts> | null> {
  const rows = await readAll<FactsRow>(admin, "hone_admin_studio_facts", { p_studio: studioId }, "studio_id");
  return rows && new Map(rows.map((row) => [row.studio_id, { lastActivityAt: row.last_activity_at, newWorkStopsAt: row.new_work_stops_at }]));
}
