import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SuppressionCandidate } from "./suppression";


export const SUPPRESSION_READ_PAGE_SIZE = 1000;
export const SUPPRESSION_READ_MAX_PAGES = 100;

export type SuppressionCandidatesRead =
  | { ok: true; candidates: SuppressionCandidate[] }
  | { ok: false };

type ReadOptions = {
  optedOutOnly: boolean;
};

type PageAnswer = PromiseLike<{ data: unknown; error: unknown }>;

type KeysetQuery = {
  not(column: string, operator: "is", value: null): KeysetQuery;
  gt(column: string, value: string): KeysetQuery;
  order(column: string, options: { ascending: boolean }): KeysetQuery;
  limit(count: number): PageAnswer;
};

async function readAllPages(page: (after: string | null) => PageAnswer): Promise<SuppressionCandidate[] | null> {
  const rows: SuppressionCandidate[] = [];
  let after: string | null = null;
  for (let pages = 0; pages < SUPPRESSION_READ_MAX_PAGES; pages += 1) {
    const { data, error } = await page(after);
    if (error || !Array.isArray(data)) return null;
    if (data.length === 0) return rows;
    rows.push(...(data as SuppressionCandidate[]));
    const last = (data[data.length - 1] as { id?: unknown }).id;
    if (typeof last !== "string" || (after !== null && last <= after)) return null;
    after = last;
  }
  return null;
}

async function read(
  page: (after: string | null) => PageAnswer,
): Promise<SuppressionCandidatesRead> {
  try {
    const candidates = await readAllPages(page);
    return candidates ? { ok: true, candidates } : { ok: false };
  } catch {
    return { ok: false };
  }
}

export function readClientSuppressionCandidates(
  admin: SupabaseClient,
  opts: ReadOptions,
): Promise<SuppressionCandidatesRead> {
  return read((after) => {
    let q = admin
      .from("clients")
      .select("id, studio_id, phone, sms_opted_out_at, sms_opt_out_source") as unknown as KeysetQuery;
    q = q.not("phone", "is", null);
    if (opts.optedOutOnly) q = q.not("sms_opted_out_at", "is", null);
    if (after !== null) q = q.gt("id", after);
    return q.order("id", { ascending: true }).limit(SUPPRESSION_READ_PAGE_SIZE);
  });
}

export function readProspectSuppressionCandidates(
  admin: SupabaseClient,
  opts: ReadOptions,
): Promise<SuppressionCandidatesRead> {
  return read((after) => {
    let q = admin.rpc("waitlist_prospect_suppression_candidates") as unknown as KeysetQuery;
    if (opts.optedOutOnly) q = q.not("sms_opted_out_at", "is", null);
    if (after !== null) q = q.gt("id", after);
    return q.order("id", { ascending: true }).limit(SUPPRESSION_READ_PAGE_SIZE);
  });
}
