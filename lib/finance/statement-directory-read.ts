import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { clientDisplayName } from "@/lib/clients/identity";
import { localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { buildDirectory, type DirectoryResult, type FinderClient } from "./statement-directory";
import { readAppointmentsKeyset, readMoneyForAppointments, readVisitNames } from "./statement-money-read";
import { isYearMonth, monthRange, STATEMENT_MAX_SANE_MONTH, STATEMENT_MIN_MONTH, type YearMonth } from "./statement-period";

export type StatementDirectoryRead =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "read_failed" | "too_many_appointments" | "currency_unknown" | "month_out_of_range" }
  | { access: "granted"; ok: true; month: YearMonth; label: string; timezone: string; directory: DirectoryResult };

export async function loadStatementDirectory(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  studioCurrency: string | null,
  month: YearMonth,
  now: Date,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<StatementDirectoryRead> {
  if (practitioner.role !== "owner") return { access: "refused" };
  if (!studioCurrency) return { access: "granted", ok: false, reason: "currency_unknown" };
  if (!isYearMonth(month) || month < STATEMENT_MIN_MONTH || month > STATEMENT_MAX_SANE_MONTH) return { access: "granted", ok: false, reason: "month_out_of_range" };
  const failed = { access: "granted", ok: false, reason: "read_failed" } as const;

  const supabase = supabaseClient ?? (await createClient());
  const range = monthRange(month);
  const startUtc = utcInstantFromLocal(range.startLocal, "00:00", studio.timezone).toISOString();
  const endUtc = utcInstantFromLocal(range.endLocalExclusive, "00:00", studio.timezone).toISOString();

  const appts = await readAppointmentsKeyset(supabase, studio.id, { startUtc, endUtc });
  if (!appts.ok) return appts.reason === "too_many_appointments" ? { access: "granted", ok: false, reason: "too_many_appointments" } : failed;
  const money = await readMoneyForAppointments(supabase, studio.id, appts.rows.map((a) => a.id));
  if (!money.ok) return failed;
  const { serviceNames, practitionerNames } = await readVisitNames(supabase, studio.id, appts.rows);

  const clientIds = [...new Set(appts.rows.map((a) => a.clientId))];
  const names = clientIds.length
    ? await readInChunks<{ id: string; name: string | null; preferred_name: string | null }>(clientIds, (chunk) =>
        supabase.from("clients").select("id, name, preferred_name").eq("studio_id", studio.id).in("id", chunk),
      )
    : { ok: true as const, rows: [] as { id: string; name: string | null; preferred_name: string | null }[] };
  if (!names.ok) return failed;
  const clientNames = new Map<string, string>(names.rows.map((r) => [r.id, clientDisplayName({ name: r.name ?? "", preferred_name: r.preferred_name })]));

  const built = buildDirectory({
    studioCurrency,
    timezone: studio.timezone,
    nowIso: now.toISOString(),
    month,
    appointments: appts.rows,
    cardRows: money.cardRows,
    settlementRows: money.settlementRows,
    legacyFeeRows: money.legacyFeeRows,
    serviceNames,
    practitionerNames,
    clientNames,
  });
  if (!built.ok) return failed;
  return { access: "granted", ok: true, month, label: range.label, timezone: studio.timezone, directory: built.value };
}

export type FinderClientsRead =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "read_failed" }
  | { access: "granted"; ok: true; clients: FinderClient[] };

const FINDER_COLUMNS = "id, name, preferred_name, archived_at";
const FINDER_BLOCK = 500;
const FINDER_MAX_BLOCKS = 50;

export async function loadFinderClients(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id">,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<FinderClientsRead> {
  if (practitioner.role !== "owner") return { access: "refused" };
  const supabase = supabaseClient ?? (await createClient());
  const failed = { access: "granted", ok: false, reason: "read_failed" } as const;
  const clients: FinderClient[] = [];
  const seen = new Set<string>();
  let afterId: string | null = null;
  for (let block = 0; ; block++) {
    if (block >= FINDER_MAX_BLOCKS) return failed;
    let q = supabase.from("clients").select(FINDER_COLUMNS).eq("studio_id", studio.id);
    if (afterId !== null) q = q.gt("id", afterId);
    const { data, error } = await q.order("id", { ascending: true }).limit(FINDER_BLOCK);
    if (error) return failed;
    const rows = (data ?? []) as unknown as { id: string; name: string | null; preferred_name: string | null; archived_at: string | null }[];
    if (rows.length > FINDER_BLOCK) return failed;
    for (const r of rows) {
      if (seen.has(r.id)) return failed;
      seen.add(r.id);
      clients.push({ id: r.id, name: r.name ?? "", preferredName: r.preferred_name ?? null, archived: r.archived_at !== null && r.archived_at !== undefined });
    }
    if (rows.length < FINDER_BLOCK) break;
    afterId = rows[rows.length - 1].id;
  }
  return { access: "granted", ok: true, clients };
}

export const LAST_VISIT_MAX_CLIENTS = 40;
const LAST_VISIT_PARALLEL = 10;

export type LastVisitsRead =
  | { access: "refused" }
  | { access: "granted"; ok: false }
  | { access: "granted"; ok: true; lastVisit: Record<string, string | null> };

export async function loadLastVisitDates(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  clientIds: readonly string[],
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<LastVisitsRead> {
  if (practitioner.role !== "owner") return { access: "refused" };
  if (clientIds.length > LAST_VISIT_MAX_CLIENTS) return { access: "granted", ok: false };
  const supabase = supabaseClient ?? (await createClient());
  const lastVisit: Record<string, string | null> = {};
  for (let from = 0; from < clientIds.length; from += LAST_VISIT_PARALLEL) {
    const group = clientIds.slice(from, from + LAST_VISIT_PARALLEL);
    const reads = await Promise.all(
      group.map((id) =>
        supabase
          .from("appointments")
          .select("starts_at")
          .eq("studio_id", studio.id)
          .eq("client_id", id)
          .eq("status", "completed")
          .order("starts_at", { ascending: false })
          .limit(1),
      ),
    );
    for (const [i, { data, error }] of reads.entries()) {
      if (error) return { access: "granted", ok: false };
      const row = ((data ?? []) as unknown as { starts_at: string }[])[0];
      lastVisit[group[i]] = row ? localDateString(new Date(row.starts_at), studio.timezone) : null;
    }
  }
  return { access: "granted", ok: true, lastVisit };
}
