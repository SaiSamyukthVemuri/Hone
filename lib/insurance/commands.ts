import "server-only";

import type { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { insuranceAccess } from "./server";

export const TRY_AGAIN = "We couldn't save this. Nothing was changed. Please try again.";
const REFUSED: Record<string, string> = {
  changed: "Someone changed this since you opened it. Refresh to see the latest, then try again.",
  not_authorized: "You don't have access to change this.",
  not_available: "Insurance isn't available for this studio yet.",
  currency_missing: "Set up payments first, so Hone knows your country and currency.",
  invalid: "Some of this couldn't be saved. Check the dates and numbers and try again.",
  not_found: "This record isn't there any more. Refresh and try again.",
  name_taken: "You already have an insurer with this name.",
  start_needed: "Enter the date the new coverage starts. It must be after the old coverage started.",
  claim_exists: "This visit is on a claim. Correct the claim first.",
};
export const refusal = (word: unknown) => REFUSED[String(word)] ?? TRY_AGAIN;
export type Outcome<T = object> = ({ ok: true } & T) | { ok: false; error: string };
type Who = Awaited<ReturnType<typeof getCurrentPractitionerWithStudio>>;

export async function insuranceStudio({ studio }: Who, need: "any" | "owner"): Promise<{ id: string } | { error: string }> {
  const access = await insuranceAccess(studio.id);
  if (access.role === null || (need === "owner" && access.role !== "owner")) return { error: refusal("not_authorized") };
  return { id: studio.id };
}

type Db = Awaited<ReturnType<typeof createClient>>;
export async function command(run: (db: Db) => PromiseLike<{ data: unknown; error: unknown }>, done = "saved"): Promise<Outcome<{ row: Record<string, unknown> }>> {
  try {
    const { data, error } = await run(await createClient());
    if (error) return { ok: false, error: TRY_AGAIN };
    const first = Array.isArray(data) ? data[0] : data;
    const row = (typeof first === "object" && first !== null ? first : { result: first }) as Record<string, unknown>;
    return row.result === done ? { ok: true, row } : { ok: false, error: refusal(row.result) };
  } catch {
    return { ok: false, error: TRY_AGAIN };
  }
}
