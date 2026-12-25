import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays, utcInstantFromLocal } from "@/lib/booking/tz";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { fetchAllRows } from "@/lib/export/paginate";
import { createClient } from "@/lib/supabase/server";

import { limited } from "./limited";
import type { Period } from "./period";
import { needsTaxRate, recordedPrices, type BillPriceRow, type SettlementPriceRow, type TaxRateRow } from "./recorded-price";
import type { Who } from "./repository";
import type { ServiceBookRead } from "./service-book";
import { buildServiceBook, type VisitRow } from "./service-book-build";

export const MAX_BOOK_VISITS = 5000;
const PAGE = 500;
const PRICE_READS_AT_ONCE = 8;

export async function loadServiceBook(who: Who, currency: string, period: Period, now: Date = new Date(), client?: SupabaseClient): Promise<ServiceBookRead> {
  // Security: studio money is owner-only, so this refuses before any read.
  if (who.practitioner.role !== "owner") return { ok: false, reason: "refused" };
  try {
    return await readBook(client ?? (await createClient()), who, currency, period, now);
  } catch {
    return { ok: false, reason: "read_failed" };
  }
}

async function readBook(db: SupabaseClient, who: Who, currency: string, period: Period, now: Date): Promise<ServiceBookRead> {
  const { id: studioId, timezone } = who.studio;
  const from = utcInstantFromLocal(period.start, "00:00", timezone).toISOString();
  const to = utcInstantFromLocal(addDays(period.end, 1), "00:00", timezone).toISOString();
  let reached = 0;
  const [visits, team] = await Promise.all([
    fetchAllRows<VisitRow>(async (a, b) => {
      const page = await db.from("appointments")
        .select("id, starts_at, ends_at, status, duration_minutes, client_id, practitioner_id, clients(name, preferred_name), service:services(name, price_cents)")
        .eq("studio_id", studioId).gte("starts_at", from).lt("starts_at", to).order("starts_at").order("id").range(a, b)
        .returns<VisitRow[]>();
      reached = a + (page.data?.length ?? 0);
      return page;
    }, { rowKey: (r) => r.id, pageSize: PAGE, maxPages: MAX_BOOK_VISITS / PAGE }),
    db.from("practitioners").select("id, display_name").eq("studio_id", studioId).limit(200),
  ]);
  if (visits.error) return { ok: false, reason: reached >= MAX_BOOK_VISITS ? "too_many" : "read_failed" };
  if (team.error) return { ok: false, reason: "read_failed" };
  const rows = visits.data ?? [];
  const recorded = await readRecordedPrices(db, studioId, currency, rows.filter((r) => r.status === "completed").map((r) => r.id));
  const practitionerNames = Object.fromEntries((team.data ?? []).map((p: { id: string; display_name: string | null }) => [p.id, p.display_name ?? "Practitioner"]));
  const book = recorded && buildServiceBook({ period, now, timezone, rows, practitionerNames, recorded });
  return book ? { ok: true, book } : { ok: false, reason: "read_failed" };
}

async function readRecordedPrices(db: SupabaseClient, studioId: string, currency: string, appointmentIds: readonly string[]) {
  const slot = limited(PRICE_READS_AT_ONCE);
  const [settlements, bills] = await Promise.all([
    readInChunks<SettlementPriceRow>(appointmentIds, (chunk) => slot(() =>
      db.from("appointment_settlements").select("id, appointment_id, currency, amount_cents, quoted_amount_cents, subtotal_cents, tax_cents").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk))),
    readInChunks<BillPriceRow>(appointmentIds, (chunk) => slot(() =>
      db.from("visit_bills").select("appointment_id, currency, total_cents, tax_cents, opening_settlement_id").eq("studio_id", studioId).is("superseded_at", null).in("appointment_id", chunk))),
  ]);
  if (!settlements.ok || !bills.ok) return null;
  const rates = await readInChunks<TaxRateRow>(settlements.rows.filter(needsTaxRate).map((s) => s.id), (chunk) => slot(() =>
    db.from("sale_tax_lines").select("sale_id, rate_milli_pct").eq("studio_id", studioId).eq("sale_kind", "settlement").in("sale_id", chunk)));
  return rates.ok ? recordedPrices({ appointmentIds, currency, settlements: settlements.rows, bills: bills.rows, rates: rates.rows }) : null;
}
