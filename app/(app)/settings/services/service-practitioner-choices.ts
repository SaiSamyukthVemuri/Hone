import { createClient } from "@/lib/supabase/server";
import { dbErrorCode } from "@/lib/logging/error-class";
import type { ServicePractitionerOption } from "./ServicePractitionersForm";

// HON-48 A1. The Services settings data for "who offers this service": the
// studio's ACTIVE practitioners and, per service, who is eligible today. Read
// through the signed-in client (service_practitioners is member-readable, 0134).
// A failed read returns null and the section is left out rather than shown
// with every box unticked, which would read as "nobody offers this".

export type ServicePractitionerChoices = {
  practitioners: ServicePractitionerOption[];
  eligibleByService: Record<string, string[]>;
};

// PostgREST caps every response at max_rows (supabase/config.toml: 1000), so an
// unbounded read silently truncates: 101 services x 10 practitioners lost the
// last rows, those boxes rendered unticked, and saving that service REMOVED
// those practitioners (Codex P2 on #1961). Every read here pages in a stable
// order until a short page. Past the ceiling it errors rather than return a
// partial set, which callers treat as a failed read. A failure carries only a
// safe code (dbErrorCode), never the database's own text.
export const SERVICE_PRACTITIONER_PAGE_SIZE = 1000;
const MAX_PAGES = 50;

type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;
export const PAGE_CEILING_CODE = "page_ceiling";

export async function readAllPages<T>(page: (from: number, to: number) => Page<T>): Promise<{ data: T[]; failure: { code: string } | null }> {
  const all: T[] = [];
  for (let n = 0; n < MAX_PAGES; n++) {
    const from = n * SERVICE_PRACTITIONER_PAGE_SIZE;
    const { data, error } = await page(from, from + SERVICE_PRACTITIONER_PAGE_SIZE - 1);
    if (error) return { data: [], failure: { code: dbErrorCode(error) } };
    const batch = data ?? [];
    all.push(...batch);
    if (batch.length < SERVICE_PRACTITIONER_PAGE_SIZE) return { data: all, failure: null };
  }
  return { data: [], failure: { code: PAGE_CEILING_CODE } };
}

export async function loadServicePractitionerChoices(studioId: string): Promise<ServicePractitionerChoices | null> {
  const supabase = await createClient();
  const [roster, rows] = await Promise.all([
    readAllPages<{ id: string; display_name: string | null; email: string | null; role: string }>((from, to) => supabase
      .from("practitioners").select("id, display_name, email, role").eq("studio_id", studioId).eq("active", true)
      .order("id").range(from, to)),
    readAllPages<{ service_id: string; practitioner_id: string }>((from, to) => supabase
      .from("service_practitioners").select("service_id, practitioner_id").eq("studio_id", studioId)
      .order("service_id").order("practitioner_id").range(from, to)),
  ]);
  if (roster.failure || rows.failure) {
    console.error(JSON.stringify({
      event: "service_practitioners_choices_read_failed",
      code: dbErrorCode(roster.failure ?? rows.failure, [PAGE_CEILING_CODE]),
      timestamp: new Date().toISOString(),
    }));
    return null;
  }
  const practitioners = roster.data
    .map((p) => ({ id: p.id, name: p.display_name?.trim() || p.email || "Practitioner", owner: p.role === "owner" }))
    .sort((a, b) => Number(b.owner) - Number(a.owner) || a.name.localeCompare(b.name));
  const eligibleByService: Record<string, string[]> = {};
  for (const r of rows.data) {
    (eligibleByService[r.service_id] ??= []).push(r.practitioner_id);
  }
  return { practitioners, eligibleByService };
}
