"use server";

import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { addDays } from "@/lib/booking/tz";
import { parseSourceDate } from "@/lib/practice-finance/notion-import";
import type { OutstandingRead } from "@/lib/practice-finance/outstanding";
import { loadOutstanding } from "@/lib/practice-finance/outstanding-read";
import type { ServiceBookRead } from "@/lib/practice-finance/service-book";
import { loadServiceBook } from "@/lib/practice-finance/service-book-read";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";

const LONGEST_RANGE_DAYS = 370;
const isDate = (d: unknown) => typeof d === "string" && parseSourceDate(d) === d;

export async function readServiceBookAction(studioId: string, start: string, end: string): Promise<ServiceBookRead> {
  const who = await getCurrentPractitionerWithStudio();
  // Security: only the owner of the studio this page was opened for may read its money.
  if (who.practitioner.role !== "owner" || studioId !== who.studio.id) return { ok: false, reason: "refused" };
  if (!isDate(start) || !isDate(end) || start > end) return { ok: false, reason: "read_failed" };
  if (end > addDays(start, LONGEST_RANGE_DAYS)) return { ok: false, reason: "too_long" };
  const j = await getStudioPaymentJurisdiction(who.studio.id);
  return j.ok ? loadServiceBook(who, j.jurisdiction.currency, { start, end }) : { ok: false, reason: "read_failed" };
}

export async function readOutstandingAction(studioId: string): Promise<OutstandingRead> {
  const who = await getCurrentPractitionerWithStudio();
  // Security: only the owner of the studio this page was opened for may read its balances.
  if (who.practitioner.role !== "owner" || studioId !== who.studio.id) return { status: "failed" };
  const j = await getStudioPaymentJurisdiction(who.studio.id);
  return j.ok ? loadOutstanding(who, j.jurisdiction.currency) : { status: "failed" };
}
