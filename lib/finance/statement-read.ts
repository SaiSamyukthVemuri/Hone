import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { utcInstantFromLocal } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { createClient } from "@/lib/supabase/server";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { readMoneyForAppointments } from "./statement-money-read";
import type { Studio } from "@/lib/types/database";

import { isYearMonth, monthRange, shiftYearMonth, STATEMENT_MAX_SANE_MONTH, STATEMENT_MIN_MONTH, type YearMonth } from "./statement-period";
import { buildStatement, type Statement } from "./statement";

const APPT_CAP = 1000;
const APPOINTMENT_COLUMNS = "id, status, starts_at, ends_at, client_id, practitioner_id, service_id, clients(name, preferred_name)";

function statementWindow(month: YearMonth, timezone: string) {
  const range = monthRange(month);
  const startUtc = utcInstantFromLocal(range.startLocal, "00:00", timezone).toISOString();
  const endUtc = utcInstantFromLocal(range.endLocalExclusive, "00:00", timezone).toISOString();
  return { startUtc, endUtc };
}

export type StatementView =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "read_failed" | "too_many_appointments" | "currency_unknown" | "month_out_of_range" }
  | {
      access: "granted";
      ok: true;
      month: YearMonth;
      label: string;
      timezone: string;
      startLocal: string;
      endLocalExclusive: string;
      statement: Statement;
      visitInfo: Record<string, { clientName: string; clientId: string | null; serviceName: string | null; minutes: number | null }>;
      noPaymentVisits: { appointmentId: string; startsAt: string; practitionerId: string | null }[];
      practitionerNames: Record<string, string>;
      settlementQuotes: Record<string, number>;
    };

export function visitMinutes(startsAt: string, endsAt: string | null): number | null {
  if (!endsAt) return null;
  const ms = Date.parse(endsAt) - Date.parse(startsAt);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.round(ms / 60000);
}

type ApptRow = {
  id: string;
  status: string | null;
  starts_at: string;
  ends_at: string | null;
  client_id: string | null;
  practitioner_id: string | null;
  service_id: string | null;
  clients: { name: string | null; preferred_name: string | null } | { name: string | null; preferred_name: string | null }[] | null;
};

export async function loadStatementView(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  month: YearMonth,
  studioCurrency: string | null,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<StatementView> {
  if (practitioner.role !== "owner") return { access: "refused" };
  if (!isYearMonth(month) || month < STATEMENT_MIN_MONTH || month > STATEMENT_MAX_SANE_MONTH) return { access: "granted", ok: false, reason: "month_out_of_range" };
  if (!studioCurrency) return { access: "granted", ok: false, reason: "currency_unknown" };

  const supabase = supabaseClient ?? (await createClient());
  const { startUtc, endUtc } = statementWindow(month, studio.timezone);
  const { data: apptData, error: apptError } = await supabase
    .from("appointments")
    .select(APPOINTMENT_COLUMNS)
    .eq("studio_id", studio.id)
    .gte("starts_at", startUtc)
    .lt("starts_at", endUtc)
    .order("starts_at", { ascending: true })
    .limit(APPT_CAP);
  if (apptError) return { access: "granted", ok: false, reason: "read_failed" };
  const appts = (apptData ?? []) as unknown as ApptRow[];
  if (appts.length >= APPT_CAP) return { access: "granted", ok: false, reason: "too_many_appointments" };

  return statementForAppointments(supabase, studio, month, studioCurrency, appts);
}

// Constraint: Each month's ledger, taxes, refunds, limits and error state remain independent.
export async function prepareStatementMonths(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  months: readonly YearMonth[],
  currency: string,
  supabase: SupabaseClient,
) {
  const single = (month: YearMonth) => loadStatementView(practitioner, studio, month, currency, supabase);
  if (practitioner.role !== "owner" || !currency || months.length < 2 || months.length > 24) return single;
  if (!months.every((m, i) => isYearMonth(m) && m >= STATEMENT_MIN_MONTH && m <= STATEMENT_MAX_SANE_MONTH && m === shiftYearMonth(months[0], i))) return single;

  const windows = months.map(m => statementWindow(m, studio.timezone));
  const { data, error, count } = await supabase.from("appointments")
    .select(APPOINTMENT_COLUMNS, { count: "exact" })
    .eq("studio_id", studio.id)
    .gte("starts_at", windows[0].startUtc)
    .lt("starts_at", windows[windows.length - 1].endUtc)
    .order("starts_at", { ascending: true })
    .limit(APPT_CAP);
  if (error || !data || count !== data.length || data.length >= APPT_CAP) return single;

  const byMonth = new Map(months.map(m => [m, [] as ApptRow[]]));
  const ends = windows.map(w => Date.parse(w.endUtc));
  const start = Date.parse(windows[0].startUtc);
  for (const row of data as unknown as ApptRow[]) {
    const at = Date.parse(row.starts_at);
    const index = ends.findIndex(end => at < end);
    if (index < 0 || at < start) return single;
    byMonth.get(months[index])!.push(row);
  }
  return (month: YearMonth) => {
    const appts = byMonth.get(month);
    return appts ? statementForAppointments(supabase, studio, month, currency, appts) : single(month);
  };
}

async function statementForAppointments(
  supabase: SupabaseClient,
  studio: Pick<Studio, "id" | "timezone">,
  month: YearMonth,
  studioCurrency: string,
  appts: ApptRow[],
): Promise<StatementView> {
  const range = monthRange(month);
  const ids = appts.map((a) => a.id);
  const serviceIds = [...new Set(appts.map((a) => a.service_id).filter(Boolean))] as string[];
  const practitionerIds = [...new Set(appts.map((a) => a.practitioner_id).filter(Boolean))] as string[];
  const labels = Promise.all([
    readInChunks<{ id: string; name: string }>(serviceIds, (chunk) => supabase.from("services").select("id, name").eq("studio_id", studio.id).in("id", chunk)),
    readInChunks<{ id: string; display_name: string | null }>(practitionerIds, (chunk) => supabase.from("practitioners").select("id, display_name").eq("studio_id", studio.id).in("id", chunk)),
  ]);
  // Constraint: A failed ledger takes precedence even if a parallel label lookup throws.
  labels.catch(() => undefined);

  const empty = buildStatement({ studioCurrency, appointments: [], cardRows: [], settlementRows: [], legacyFeeRows: [] });
  if (ids.length === 0) {
    return { access: "granted", ok: true, month, label: range.label, timezone: studio.timezone, startLocal: range.startLocal, endLocalExclusive: range.endLocalExclusive, statement: empty, visitInfo: {}, practitionerNames: {}, settlementQuotes: {}, noPaymentVisits: [] };
  }

  const money = await readMoneyForAppointments(supabase, studio.id, ids, { platformFees: true });
  if (!money.ok) return { access: "granted", ok: false, reason: "read_failed" };
  const [svc, prac] = await labels;
  const svcName = new Map(svc.ok ? svc.rows.map((s) => [s.id, s.name]) : []);
  const { cardRows, settlementRows, legacyFeeRows } = money;

  const statement = buildStatement({
    studioCurrency,
    appointments: appts.map((a) => ({ id: a.id, practitionerId: a.practitioner_id, startsAt: a.starts_at })),
    cardRows,
    settlementRows,
    legacyFeeRows,
  });

  const practitionerNames: Record<string, string> = {};
  if (prac.ok) for (const r of prac.rows) if (r.display_name && r.display_name.trim()) practitionerNames[r.id] = r.display_name.trim();

  const visitInfo: Record<string, { clientName: string; clientId: string | null; serviceName: string | null; minutes: number | null }> = {};
  for (const a of appts) {
    const c = Array.isArray(a.clients) ? a.clients[0] : a.clients;
    visitInfo[a.id] = {
      clientName: c ? clientDisplayName({ name: c.name ?? "", preferred_name: c.preferred_name }) : "Client",
      clientId: a.client_id,
      serviceName: a.service_id ? svcName.get(a.service_id) ?? null : null,
      minutes: visitMinutes(a.starts_at, a.ends_at),
    };
  }

  const settlementQuotes: Record<string, number> = {};
  const disagreeing = new Set<string>();
  for (const r of settlementRows) {
    const quoted = r.quotedAmountCents;
    if (typeof quoted !== "number" || !Number.isInteger(quoted) || quoted < 0) continue;
    const prior = settlementQuotes[r.appointmentId];
    if (prior !== undefined && prior !== quoted) disagreeing.add(r.appointmentId);
    settlementQuotes[r.appointmentId] = quoted;
  }
  for (const id of disagreeing) delete settlementQuotes[id];

  const withMoney = new Set(statement.visits.map((v) => v.appointmentId));
  const noPaymentVisits = appts
    .filter((a) => a.status === "completed" && !withMoney.has(a.id))
    .map((a) => ({ appointmentId: a.id, startsAt: a.starts_at, practitionerId: a.practitioner_id }));

  return {
    access: "granted",
    ok: true,
    month,
    label: range.label,
    timezone: studio.timezone,
    startLocal: range.startLocal,
    endLocalExclusive: range.endLocalExclusive,
    statement,
    visitInfo,
    practitionerNames,
    settlementQuotes,
    noPaymentVisits,
  };
}
