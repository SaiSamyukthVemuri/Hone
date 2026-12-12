import { clientDisplayName } from "@/lib/clients/identity";
import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeName } from "@/lib/import/quick-import";
import { normalizePhoneForSms } from "@/lib/sms/phone";

export type PossibleDuplicateReason = "phone" | "name_dob";

export type PossibleDuplicate = {
  reason: PossibleDuplicateReason;
  clientId: string;
  clientName: string;
  archived: boolean;
};

export type PossibleDuplicateCheck =
  | { kind: "none" }
  | { kind: "match"; duplicates: PossibleDuplicate[] }
  | { kind: "unavailable"; code: string | null };

type Candidate = { id: string; name: string; preferred_name: string | null; archived_at: string | null };

const CANDIDATE_COLUMNS = "id, name, preferred_name, archived_at";
const CANDIDATE_PAGE = 1000;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

async function readAllCandidates(
  supabase: SupabaseClient,
  studioId: string,
  column: "sms_phone" | "date_of_birth",
  value: string,
): Promise<{ ok: true; rows: Candidate[] } | { ok: false; code: string | null }> {
  const rows: Candidate[] = [];
  const seen = new Set<string>();
  let afterId: string | null = null;
  for (;;) {
    let query = supabase
      .from("clients")
      .select(CANDIDATE_COLUMNS)
      .eq("studio_id", studioId)
      .eq(column, value);
    if (afterId !== null) query = query.gt("id", afterId);
    const { data, error } = await query.order("id", { ascending: true }).range(0, CANDIDATE_PAGE - 1);
    if (error) return { ok: false, code: error.code ?? null };
    const page = (data ?? []) as Candidate[];
    if (page.length === 0) return { ok: true, rows };
    for (const c of page) {
      if (seen.has(c.id)) return { ok: false, code: null };
      seen.add(c.id);
      rows.push(c);
    }
    afterId = page[page.length - 1].id;
  }
}

function asDuplicate(reason: PossibleDuplicateReason, c: Candidate): PossibleDuplicate {
  return { reason, clientId: c.id, clientName: clientDisplayName(c), archived: c.archived_at != null };
}

export async function findPossibleDuplicateClient(
  supabase: SupabaseClient,
  studioId: string,
  input: { name: string; phone: string | null; dateOfBirth: string | null },
): Promise<PossibleDuplicateCheck> {
  const found = new Map<string, PossibleDuplicate>();
  const smsPhone = normalizePhoneForSms(input.phone);
  if (smsPhone) {
    const read = await readAllCandidates(supabase, studioId, "sms_phone", smsPhone);
    if (!read.ok) return { kind: "unavailable", code: read.code };
    for (const c of read.rows) {
      if (!found.has(c.id)) found.set(c.id, asDuplicate("phone", c));
    }
  }

  const name = normalizeName(input.name);
  const dob = input.dateOfBirth?.trim() ?? "";
  if (name && ISO_DATE_RE.test(dob)) {
    const read = await readAllCandidates(supabase, studioId, "date_of_birth", dob);
    if (!read.ok) return { kind: "unavailable", code: read.code };
    for (const c of read.rows) {
      if (normalizeName(c.name) === name && !found.has(c.id)) {
        found.set(c.id, asDuplicate("name_dob", c));
      }
    }
  }

  return found.size === 0 ? { kind: "none" } : { kind: "match", duplicates: [...found.values()] };
}
