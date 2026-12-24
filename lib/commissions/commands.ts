import "server-only";

import type { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { commissionAccess } from "./server";

export const TRY_AGAIN = "We couldn't save this. Please try again.";
const NOT_YOURS = "Only the studio owner can change commissions.";

const NOT_OPEN = "Commissions aren't available for this studio yet.";

const REFUSED: Record<string, string> = {
  changed: "Something changed since you opened this page. Refresh to see the latest, then try again.",
  not_authorized: NOT_YOURS,
  not_available: NOT_OPEN,
  invalid: "Some of this couldn't be saved. Check the details and try again.",
  invalid_rules: "Check the rates. Each one must be between 0% and 100%, with one rate for everything else.",
  invalid_dates: "The end date must be on or after the start date.",
  whole_months: "Rates with steps count a whole month. Start on the 1st, and end on the last day of a month.",
  period_closed: "A statement already covers that date, so its rates can't change. Start after the last statement ends.",
  start_is_closed: "The start date can't change once a statement is final.",
  already_reversed: "That adjustment was already undone.",
  already_finalized: "A statement already covers some of these dates.",
  already_paid: "This statement is already marked as paid.",
  nothing_due: "There is nothing to pay on this statement.",
  not_found: "That payment was already removed.",
};

export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; error: string };

type Who = Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;

export async function ownerStudio({ practitioner, studio }: Who): Promise<{ id: string } | { error: string }> {
  if (practitioner.role !== "owner") return { error: NOT_YOURS };
  if (!(await commissionAccess(studio.id)).available) return { error: NOT_OPEN };
  return { id: studio.id };
}

type Db = Awaited<ReturnType<typeof createClient>>;

export async function command(run: (db: Db) => PromiseLike<{ data: unknown; error: unknown }>, done: string): Promise<Outcome<{ row: Record<string, unknown> }>> {
  try {
    const { data, error } = await run(await createClient());
    if (error) return { ok: false, error: TRY_AGAIN };
    const row = (Array.isArray(data) ? data[0] : typeof data === "object" && data !== null ? data : { result: data }) as Record<string, unknown>;
    if (row?.result === done) return { ok: true, row };
    return { ok: false, error: REFUSED[String(row?.result)] ?? TRY_AGAIN };
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
}

export const isUuid = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
