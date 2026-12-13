import "server-only";

import { createClient } from "@/lib/supabase/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { addDays, localDateString } from "@/lib/booking/tz";
import { fetchAllRows } from "@/lib/export/paginate";
import { isReceiptRouteId } from "@/lib/billing/receipt-view-href";
import type { ReceiptPeriod } from "@/lib/billing/receipt-period";

const RECEIPT_LIMIT = 10;
const PAGE_SIZE = 500;
const MAX_ROWS = 10_000;

export type ReceiptListRow = {
  id: string;
  appointment_id: string | null;
  charge_reason: string | null;
  amount_cents: number;
  currency: string;
  charged_at: string;
};

export type OwnerCardReceiptResult =
  | { ok: true; rows: ReceiptListRow[] }
  | { ok: false; reason: "not_authorized" | "read_failed" | "too_many" };

function readFailed(code: string): OwnerCardReceiptResult {
  console.error(JSON.stringify({ event: "owner_card_receipts_read_failed", code }));
  return { ok: false, reason: "read_failed" };
}

export async function loadOwnerCardReceipts({ viewer, studioId, clientId, studioTimezone, period, appointmentIds }: {
  viewer: { role: string | null };
  studioId: string;
  clientId: string;
  studioTimezone: string;
  period: ReceiptPeriod;
  appointmentIds?: readonly string[];
}): Promise<OwnerCardReceiptResult> {
  if (viewer.role !== "owner" || !isReceiptRouteId(studioId) || !isReceiptRouteId(clientId)
    || (appointmentIds && (!appointmentIds.length || !appointmentIds.every(isReceiptRouteId)))) {
    return { ok: false, reason: "not_authorized" };
  }

  try {
    const supabase = await createClient();
    const liveMode = inferStripeLivemode();
    const read = (withCount = false) => {
      let query = supabase
        .from("payment_charge_attempts")
        .select("id, appointment_id, charge_reason, amount_cents, currency, charged_at", withCount ? { count: "exact" } : undefined)
        .eq("studio_id", studioId)
        .eq("client_id", clientId)
        .eq("status", "succeeded")
        .eq("stripe_livemode", liveMode)
        .not("stripe_payment_intent_id", "is", null)
        .neq("stripe_payment_intent_id", "")
        .not("charged_at", "is", null);
      if (appointmentIds) query = query.in("appointment_id", appointmentIds);
      if ("startLocal" in period) {
        // Constraint: some zones change clocks at midnight, so apply exact local dates after the UTC read.
        query = query.gte("charged_at", `${addDays(period.startLocal, -1)}T00:00:00Z`)
          .lt("charged_at", `${addDays(period.endLocalExclusive, 1)}T00:00:00Z`);
      }
      return query.order("charged_at", { ascending: false }).order("id", { ascending: false });
    };

    if (period.kind === "recent") {
      const { data, error } = await read().limit(RECEIPT_LIMIT);
      return error || data === null ? readFailed(dbErrorCode(error)) : { ok: true, rows: data };
    }

    let expectedCount: number | null = null;
    let tooMany = false;
    const result = await fetchAllRows<ReceiptListRow>(async (from, to) => {
      const firstPage = from === 0;
      const { data, error, count } = await read(firstPage).range(from, to);
      if (error || data === null) return { data: null, error: { message: "Receipt page unavailable", code: dbErrorCode(error) } };
      if (firstPage) {
        if (count === null || (expectedCount !== null && expectedCount !== count)) {
          return { data: null, error: { message: "Receipt count unavailable or changed" } };
        }
        expectedCount = count;
        if (count > MAX_ROWS) {
          tooMany = true;
          return { data: null, error: { message: "Receipt range exceeds capacity" } };
        }
      }
      return { data, error: null };
    }, {
      pageSize: PAGE_SIZE,
      maxPages: Math.ceil(MAX_ROWS / PAGE_SIZE) + 1,
      rowKey: (row) => row.id,
    });
    if (tooMany) return { ok: false, reason: "too_many" };
    if (!result.data || result.error || result.data.length !== expectedCount || new Set(result.data.map((row) => row.id)).size !== expectedCount) {
      return readFailed(dbErrorCode(result.error));
    }
    const rows = "startLocal" in period ? result.data.filter((row) => {
      const day = localDateString(new Date(row.charged_at), studioTimezone);
      return day >= period.startLocal && day < period.endLocalExclusive;
    }) : result.data;
    return { ok: true, rows };
  } catch (error) {
    return readFailed(dbErrorCode(error));
  }
}
