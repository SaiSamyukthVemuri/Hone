import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { readNextAppointments, type DirectorySupabase } from "@/lib/clients/directory-read";
import {
  describePair,
  findDuplicatePairs,
  splitKeptSeparate,
  type DuplicatePair,
  type DuplicateParams,
  type ReviewClient,
  type SharedNumber,
} from "@/lib/clients/duplicate-review";
import { readLastVisits, type LastVisitSupabase } from "@/lib/clients/last-visit";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { loadMyDismissals } from "@/lib/dashboard/attention-dismissal-store";
import { dashboardDismissalsEnabled } from "@/lib/dashboard/dismissals-gate";
import { isMissingColumnError } from "@/lib/db/missing-column";
import { createClient } from "@/lib/supabase/server";

const BLOCK = 1000;
const MAX_BLOCKS = 50;
const PAIRS_PER_PAGE = 10;

type Page = { data: ReviewClient[] | null; error: { code?: string | null; message?: string | null } | null };

export type DuplicateView = {
  show: DuplicateParams["show"];
  page: number;
  pageCount: number;
  pairs: DuplicatePair[];
  counts: { review: number; separate: number };
  sharedNumbers: SharedNumber[];
  lastVisits: ReadonlyMap<string, string> | null;
  nextVisits: ReadonlyMap<string, string> | null;
  remembering: "on" | "off" | "unavailable";
  rememberedCapped: boolean;
};
export type DuplicateRead = { access: "refused" } | { access: "granted"; ok: false } | { access: "granted"; ok: true; view: DuplicateView };

const FIRST_VISIT_COLUMNS = ["pending_email", "first_visit_isolated_at", "first_visit_match_client_id", "first_visit_linked_client_id"];

function clientsQuery(db: SupabaseClient, studioId: string, columns: string) {
  return db
    .from("clients")
    .select(columns)
    .eq("studio_id", studioId)
    .eq("awaiting_first_booking", false)
    .is("archived_at", null);
}

async function readRows(run: (columns: string) => PromiseLike<unknown>): Promise<Page> {
  const attempt = (firstVisit: readonly string[]) =>
    readWithPreferredName(
      (withPreferred) =>
        run([`id, ${preferredNameColumn(withPreferred)}name, phone, sms_phone, email, date_of_birth, created_at`, ...firstVisit].join(", ")) as PromiseLike<Page>,
    );
  const full = await attempt(FIRST_VISIT_COLUMNS);
  // Constraint: 0471 and 0495 may not be applied yet. Without them no first visit can carry another client's email.
  return FIRST_VISIT_COLUMNS.some((column) => isMissingColumnError(full.error, column)) ? attempt([]) : full;
}

async function readClients(db: SupabaseClient, studioId: string): Promise<ReviewClient[] | null> {
  const rows: ReviewClient[] = [];
  for (let block = 0; block < MAX_BLOCKS; block++) {
    const after = rows.at(-1)?.id;
    const { data, error } = await readRows((columns) => {
      const q = clientsQuery(db, studioId, columns);
      return (after === undefined ? q : q.gt("id", after)).order("id", { ascending: true }).range(0, BLOCK - 1);
    });
    if (error || !data) return null;
    if (data.length === 0) return rows;
    rows.push(...data);
  }
  return null;
}

export async function readPair(db: SupabaseClient, studioId: string, x: string, y: string): Promise<{ ok: true; pair: DuplicatePair | null } | { ok: false }> {
  const { data, error } = await readRows((columns) => clientsQuery(db, studioId, columns).in("id", [x, y]));
  if (error || !data) return { ok: false };
  return { ok: true, pair: data.length === 2 ? describePair(data[0]!, data[1]!) : null };
}

export async function loadDuplicates(
  practitioner: { readonly role: string },
  studioId: string,
  params: DuplicateParams,
  now: Date,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<DuplicateRead> {
  // Security: this compares every client in the studio, so it is owner-only and refused before any read.
  if (practitioner.role !== "owner") return { access: "refused" };
  const db = supabaseClient ?? (await createClient());
  const rememberingOn = dashboardDismissalsEnabled();
  const [clients, stored] = await Promise.all([readClients(db, studioId), rememberingOn ? loadMyDismissals(studioId) : null]);
  if (!clients) return { access: "granted", ok: false };

  const { pairs, sharedNumbers } = findDuplicatePairs(clients);
  const lists = splitKeptSeparate(pairs, stored?.ok ? stored.rows : []);
  const remembering = !rememberingOn ? "off" : stored?.ok ? "on" : "unavailable";
  const show = remembering === "on" ? params.show : "review";
  const pageCount = Math.max(1, Math.ceil(lists[show].length / PAIRS_PER_PAGE));
  const page = Math.min(params.page, pageCount);
  const shown = lists[show].slice((page - 1) * PAIRS_PER_PAGE, page * PAIRS_PER_PAGE);

  const ids = [...new Set(shown.flatMap((p) => [p.a.id, p.b.id]))];
  const nowIso = now.toISOString();
  const [last, nextVisits] = await Promise.all([
    readLastVisits(db as unknown as LastVisitSupabase, studioId, ids, nowIso),
    readNextAppointments(db as unknown as DirectorySupabase, studioId, nowIso, ids),
  ]);
  return {
    access: "granted",
    ok: true,
    view: {
      show,
      page,
      pageCount,
      pairs: shown,
      counts: { review: lists.review.length, separate: lists.separate.length },
      sharedNumbers,
      lastVisits: last.ok ? last.value : null,
      nextVisits,
      remembering,
      rememberedCapped: stored?.ok === true && stored.capped,
    },
  };
}
