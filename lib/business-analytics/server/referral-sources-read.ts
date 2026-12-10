import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readInChunks } from "@/lib/dashboard/in-chunks";

import type { FigureRead } from "../figure";

// Security: each id once, from this studio, nothing extra; anything else fails the whole read.
export async function readReferralSources(supabase: SupabaseClient, studioId: string, ids: readonly string[]): Promise<FigureRead<ReadonlyMap<string, string | null>>> {
  if (ids.length === 0) return { ok: true, value: new Map() };
  const read = await readInChunks<{ id: string; studio_id: string; referral_source: string | null }>(ids, (chunk) =>
    supabase.from("appointments").select("id, studio_id, referral_source").eq("studio_id", studioId).in("id", chunk),
  );
  if (!read.ok) return { ok: false, reason: "read_failed" };
  const wanted = new Set(ids);
  const out = new Map<string, string | null>();
  for (const r of read.rows) {
    if (!wanted.has(r.id) || out.has(r.id) || r.studio_id !== studioId) return { ok: false, reason: "read_failed" };
    out.set(r.id, typeof r.referral_source === "string" ? r.referral_source : null);
  }
  if (out.size !== wanted.size) return { ok: false, reason: "read_failed" };
  return { ok: true, value: out };
}
