"use server";

import { revalidatePath } from "next/cache";

import { dismissAttentionAction, restoreAttentionAction } from "@/app/(app)/dashboard/attention-actions";
import { coveredBy, DUPLICATES_PATH, evidenceToken, isEvidenceToken, isPair, pairKey } from "@/lib/clients/duplicate-review";
import { readPair } from "@/lib/clients/duplicate-review-read";
import { dashboardDismissalsEnabled } from "@/lib/dashboard/dismissals-gate";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";

export type KeepSeparateResult = { ok: true } | { ok: false; code: "refused" | "invalid_item" | "unavailable" | "changed" };

export async function keepSeparateAction(clientA: unknown, clientB: unknown, seen: unknown): Promise<KeepSeparateResult> {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, code: "refused" };
  if (!dashboardDismissalsEnabled()) return { ok: false, code: "unavailable" };
  if (!isPair(clientA, clientB) || !isEvidenceToken(seen)) return { ok: false, code: "invalid_item" };
  const read = await readPair(await createClient(), studio.id, clientA as string, clientB as string);
  if (!read.ok) return { ok: false, code: "unavailable" };
  // Constraint: the owner may only settle what they were shown. New evidence since then has to be looked at first.
  if (!read.pair || !coveredBy(read.pair.signals, seen)) {
    revalidatePath(DUPLICATES_PATH);
    return { ok: false, code: "changed" };
  }
  const result = await dismissAttentionAction(pairKey(read.pair.a.id, read.pair.b.id), evidenceToken(read.pair.signals));
  if (result.ok) revalidatePath(DUPLICATES_PATH);
  return result;
}

export async function reviewAgainAction(clientA: unknown, clientB: unknown): Promise<KeepSeparateResult> {
  const { practitioner } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, code: "refused" };
  if (!isPair(clientA, clientB)) return { ok: false, code: "invalid_item" };
  const result = await restoreAttentionAction(pairKey(clientA as string, clientB as string));
  if (result.ok) revalidatePath(DUPLICATES_PATH);
  return result;
}
