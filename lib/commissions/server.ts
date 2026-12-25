import "server-only";

import { cache } from "react";

import { dbErrorCode } from "@/lib/logging/error-class";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { createClient } from "@/lib/supabase/server";

import { openBook, type Book, type Source } from "./book";
import type { CommissionModality } from "./rules";

export type CommissionAccess = { available: boolean; enabled: boolean; ownEarnings: boolean };
const CLOSED: CommissionAccess = { available: false, enabled: false, ownEarnings: false };

// Security: only shows or hides links; every page and command is checked again in the database.
export const commissionAccess = cache(async (studioId: string): Promise<CommissionAccess> => {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("commission_access", { p_studio_id: studioId });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) return CLOSED;
    return { available: row.available === true, enabled: row.enabled === true, ownEarnings: row.own_earnings === true };
  } catch {
    return CLOSED;
  }
});

export async function loadSource(studioId: string): Promise<Source | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("commission_source", { p_studio_id: studioId, p_livemode: inferStripeLivemode() });
  if (error) throw new Error(`Failed to load commissions: ${dbErrorCode(error)}`);
  return (data as Source | null) ?? null;
}

export async function loadBook(studioId: string): Promise<{ source: Source; book: Book } | null> {
  const source = await loadSource(studioId);
  return source ? { source, book: openBook(source) } : null;
}

export type TeamMember = { id: string; name: string; active: boolean };
export async function loadTeam(studioId: string): Promise<TeamMember[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("practitioners").select("id, display_name, active").eq("studio_id", studioId).order("display_name");
  if (error) throw new Error(`Failed to load the team: ${dbErrorCode(error)}`);
  return (data ?? []).map((p) => ({ id: p.id, name: p.display_name, active: p.active }));
}

export type ServiceOption = { id: string; name: string; modality: CommissionModality | null; active: boolean; price_cents: number | null };
export async function loadServices(studioId: string): Promise<ServiceOption[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("services").select("id, name, modality, active, price_cents").eq("studio_id", studioId).order("name");
  if (error) throw new Error(`Failed to load services: ${dbErrorCode(error)}`);
  return (data ?? []) as ServiceOption[];
}

// Security: client names are for the owner's own screens, never a statement, an export or a practitioner.
export async function loadClientNames(studioId: string, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((x): x is string => x !== null))];
  const out = new Map<string, string>();
  const supabase = await createClient();
  for (let i = 0; i < wanted.length; i += 100) {
    const { data, error } = await supabase.from("clients").select("id, name").eq("studio_id", studioId).in("id", wanted.slice(i, i + 100));
    if (error) throw new Error(`Failed to load client names: ${dbErrorCode(error)}`);
    for (const c of data ?? []) out.set(c.id, c.name);
  }
  return out;
}
