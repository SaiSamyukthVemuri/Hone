import "server-only";

import { fetchAllRows } from "@/lib/export/paginate";
import type { createAdminClient } from "@/lib/supabase/admin-server";

export type HoneFee = { readonly studioId: string; readonly currency: string; readonly month: string; readonly feeCents: number; readonly returnedCents: number | null };
export type HoneFeeSum = { readonly key: string; readonly currency: string; readonly payments: number; readonly unknownPayments: number; readonly grossCents: number; readonly returnedCents: number; readonly netCents: number };
export type HoneRevenue =
  | { readonly kind: "not_available" }
  | { readonly kind: "failed" }
  | { readonly kind: "ok"; readonly fees: readonly HoneFee[]; readonly studios: ReadonlyMap<string, { readonly name: string; readonly country: string }> };

const COUNTRY: Record<string, string> = { CA: "Canada", US: "United States" };

// Constraint: returned and net hold only payments compared with Stripe; the others are counted apart.
export function sumHoneFees(fees: readonly HoneFee[], keyOf: (f: HoneFee) => string): HoneFeeSum[] {
  const sums = new Map<string, HoneFeeSum>();
  for (const f of fees) {
    const key = keyOf(f);
    const id = `${key}|${f.currency}`;
    const s = sums.get(id) ?? { key, currency: f.currency, payments: 0, unknownPayments: 0, grossCents: 0, returnedCents: 0, netCents: 0 };
    const taken = { ...s, payments: s.payments + 1, grossCents: s.grossCents + f.feeCents };
    sums.set(id, f.returnedCents === null
      ? { ...taken, unknownPayments: s.unknownPayments + 1 }
      : { ...taken, returnedCents: s.returnedCents + f.returnedCents, netCents: s.netCents + f.feeCents - f.returnedCents });
  }
  return [...sums.values()];
}

type FeeRow = { id: string; studio_id: string; currency: string; created_at: string; platform_fee_cents: number; platform_fee_refunded_cents: number | null; platform_fee_checked_at: string | null };

// Security: only the fee Hone took leaves this read; the treatment amount is never selected.
export async function readHoneRevenue(admin: ReturnType<typeof createAdminClient>): Promise<HoneRevenue> {
  let missing = false;
  const fees = await fetchAllRows<FeeRow>(async (from, to) => {
    const page = await admin.from("payment_charge_attempts").select<string, FeeRow>("id, studio_id, currency, created_at, platform_fee_cents, platform_fee_refunded_cents, platform_fee_checked_at")
      .eq("stripe_livemode", true).eq("status", "succeeded").not("platform_fee_cents", "is", null).order("id").range(from, to);
    missing ||= page.error?.code === "42703";
    return page;
  }, { rowKey: (r) => r.id });
  if (missing) return { kind: "not_available" };
  if (fees.error || !fees.data) return { kind: "failed" };
  const [studios, countries] = await Promise.all([
    fetchAllRows<{ id: string; name: string }>((from, to) => admin.from("studios").select("id, name").order("id").range(from, to), { rowKey: (r) => r.id }),
    fetchAllRows<{ studio_id: string; payment_country: string }>((from, to) => admin.from("studio_payment_jurisdictions").select("studio_id, payment_country").order("studio_id").range(from, to), { rowKey: (r) => r.studio_id }),
  ]);
  if (!studios.data || !countries.data) return { kind: "failed" };
  const country = new Map(countries.data.map((c) => [c.studio_id, COUNTRY[c.payment_country] ?? c.payment_country]));
  return {
    kind: "ok",
    fees: fees.data.map((r) => ({ studioId: r.studio_id, currency: r.currency.toUpperCase(), month: r.created_at.slice(0, 7), feeCents: r.platform_fee_cents, returnedCents: r.platform_fee_checked_at ? r.platform_fee_refunded_cents : null })),
    studios: new Map(studios.data.map((s) => [s.id, { name: s.name, country: country.get(s.id) ?? "Not set" }])),
  };
}
