import "server-only";

import { cache } from "react";

import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createClient } from "@/lib/supabase/server";
import { visitStatus, type VisitFact, type VisitStatus } from "./status";
import type { CheckResult, Country, DocumentKind, SubmitBy, TreatmentAnswer, Unit } from "./words";

export type InsuranceAccess = { available: boolean; enabled: boolean; role: "owner" | "staff" | null };
const CLOSED: InsuranceAccess = { available: false, enabled: false, role: null };

// Security: only shows or hides screens; every read and command is checked again in the database.
export const insuranceAccess = cache(async (studioId: string): Promise<InsuranceAccess> => {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("insurance_access", { p_studio_id: studioId });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) return CLOSED;
    return { available: row.available === true, enabled: row.enabled === true, role: row.role === "owner" || row.role === "staff" ? row.role : null };
  } catch {
    return CLOSED;
  }
});

export type Code = { code?: string; text?: string; by?: string; on?: string; minutes?: string; service_id?: string };
export type Payer = { id: string; name: string; details: Record<string, string>; archived_at: string | null; revision: number };
export type InsuranceCase = {
  id: string; client_id: string; payer_id: string; rank: "primary" | "secondary"; starts_on: string | null; ends_on: string | null; amounts_in: "cad" | "usd"; copay_minor: number | null; deductible_minor: number | null;
  coinsurance_bps: number | null; details: Record<string, string>; diagnoses: Code[]; replaces_id: string | null; archived_at: string | null; revision: number; created_at: string;
};
export type Approval = { id: string; case_id: string; number: string | null; starts_on: string | null; ends_on: string | null; unit: Unit; approved: number | null; used_before: number; details: Record<string, string>; archived_at: string | null; revision: number };
export type Check = { id: string; case_id: string; result: CheckResult; treatment: TreatmentAnswer; checked_at: string; next_check_on: string | null; details: Record<string, string>; source: string; recorded_by: string };
export type InsuranceDocument = { id: string; case_id: string | null; authorization_id: string | null; kind: DocumentKind; file_name: string; size_bytes: number; expires_on: string | null; created_at: string };
export type InsuranceSettings = { enabled: boolean; practitioner_access: boolean; practice: Record<string, string>; codes: Code[]; track_approvals: boolean; check_every_days: number; submit_by: SubmitBy; revision: number };

type Answer = { data: unknown; error: unknown };
function rows<T>(a: Answer, what: string): T[] {
  if (a.error) throw new Error(`Failed to load ${what}: ${dbErrorCode(a.error)}`);
  return (a.data ?? []) as T[];
}

export async function loadCountry(studioId: string): Promise<{ country: Country; currency: "cad" | "usd" } | null> {
  const j = await getStudioPaymentJurisdiction(studioId);
  return j.ok ? { country: j.jurisdiction.country, currency: j.jurisdiction.currency } : null;
}
export async function loadSettings(studioId: string): Promise<InsuranceSettings | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("insurance_settings").select("enabled, practitioner_access, practice, codes, track_approvals, check_every_days, submit_by, revision").eq("studio_id", studioId).maybeSingle();
  if (error) throw new Error(`Failed to load the insurance settings: ${dbErrorCode(error)}`);
  return data as InsuranceSettings | null;
}
export async function loadPayers(studioId: string): Promise<Payer[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("insurance_payers").select("id, name, details, archived_at, revision").eq("studio_id", studioId).order("name");
  return rows<Payer>({ data, error }, "insurers");
}
export async function loadProviders(studioId: string): Promise<{ practitioner_id: string; details: Record<string, string>; revision: number }[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from("insurance_practitioners").select("practitioner_id, details, revision").eq("studio_id", studioId);
  return rows({ data, error }, "practitioner numbers");
}

export type ClientInsurance = { payers: Payer[]; cases: InsuranceCase[]; approvals: Approval[]; checks: Check[]; documents: InsuranceDocument[] };
export async function loadClientInsurance(studioId: string, clientId: string): Promise<ClientInsurance> {
  const supabase = await createClient();
  const [payers, cases, approvals, checks, documents] = await Promise.all([
    loadPayers(studioId),
    supabase.from("insurance_cases").select("id, client_id, payer_id, rank, starts_on, ends_on, amounts_in, copay_minor, deductible_minor, coinsurance_bps, details, diagnoses, replaces_id, archived_at, revision, created_at").eq("studio_id", studioId).eq("client_id", clientId).order("created_at", { ascending: false }),
    supabase.from("insurance_authorizations").select("id, case_id, number, starts_on, ends_on, unit, approved, used_before, details, archived_at, revision").eq("studio_id", studioId).eq("client_id", clientId).order("ends_on", { ascending: false }),
    supabase.from("insurance_checks").select("id, case_id, result, treatment, checked_at, next_check_on, details, source, recorded_by").eq("studio_id", studioId).eq("client_id", clientId).order("checked_at", { ascending: false }).limit(50),
    supabase.from("insurance_documents").select("id, case_id, authorization_id, kind, file_name, size_bytes, expires_on, created_at").eq("studio_id", studioId).eq("client_id", clientId).eq("state", "ready").order("created_at", { ascending: false }),
  ]);
  return { payers, cases: rows(cases, "insurance"), approvals: rows(approvals, "approvals"), checks: rows(checks, "checks"), documents: rows(documents, "documents") };
}

export type VisitWithStatus = VisitFact & { state: VisitStatus };
export async function loadVisits(studioId: string, range: { from: string; to: string; client?: string; visit?: string }): Promise<VisitWithStatus[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("insurance_visit_facts", { p_studio_id: studioId, p_from: range.from, p_to: range.to, p_client_id: range.client ?? null, p_appointment_id: range.visit ?? null });
  return rows<VisitFact>({ data, error }, "insurance visits").map((v) => ({ ...v, state: visitStatus(v) }));
}

export type Badge = { word: VisitStatus["word"]; tone: VisitStatus["tone"] };
// Security: the dashboard gets one word per visit. No insurer, number, diagnosis or amount.
export async function loadBadges(studioId: string, from: string, to: string): Promise<Map<string, Badge>> {
  try {
    if (!(await insuranceAccess(studioId)).enabled) return new Map();
    return new Map((await loadVisits(studioId, { from, to })).map((v) => [v.id, { word: v.state.word, tone: v.state.tone }]));
  } catch {
    return new Map();
  }
}
