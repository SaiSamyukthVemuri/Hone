import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { utcInstantFromLocal } from "@/lib/booking/tz";
import { clientDisplayName } from "@/lib/clients/identity";
import { createClient } from "@/lib/supabase/server";
import { readInChunks } from "@/lib/dashboard/in-chunks";
import { readMoneyForAppointments } from "./statement-money-read";
import type { Studio } from "@/lib/types/database";

import { isYearMonth, monthRange, STATEMENT_MAX_SANE_MONTH, STATEMENT_MIN_MONTH, type YearMonth } from "./statement-period";
import { buildStatement, type Statement } from "./statement";
import { classifyVisit } from "./statement-document";
import { visitBalanceState, type VisitBalanceState } from "./statement-screen";
import { assembleClientInputs } from "./statement-document-assemble";

const APPT_CAP = 1000;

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
      visitBalances: Record<string, VisitBalanceState>;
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
  const range = monthRange(month);
  const startUtc = utcInstantFromLocal(range.startLocal, "00:00", studio.timezone).toISOString();
  const endUtc = utcInstantFromLocal(range.endLocalExclusive, "00:00", studio.timezone).toISOString();

  const { data: apptData, error: apptError } = await supabase
    .from("appointments")
    .select("id, status, starts_at, ends_at, client_id, practitioner_id, service_id, clients(name, preferred_name)")
    .eq("studio_id", studio.id)
    .gte("starts_at", startUtc)
    .lt("starts_at", endUtc)
    .order("starts_at", { ascending: true })
    .limit(APPT_CAP);
  if (apptError) return { access: "granted", ok: false, reason: "read_failed" };
  const appts = (apptData ?? []) as unknown as ApptRow[];
  if (appts.length >= APPT_CAP) return { access: "granted", ok: false, reason: "too_many_appointments" };

  const ids = appts.map((a) => a.id);
  const empty = buildStatement({ studioCurrency, appointments: [], cardRows: [], settlementRows: [], legacyFeeRows: [] });
  if (ids.length === 0) {
    return { access: "granted", ok: true, month, label: range.label, timezone: studio.timezone, startLocal: range.startLocal, endLocalExclusive: range.endLocalExclusive, statement: empty, visitInfo: {}, practitionerNames: {}, settlementQuotes: {}, visitBalances: {}, noPaymentVisits: [] };
  }

  const money = await readMoneyForAppointments(supabase, studio.id, ids, { platformFees: true });
  if (!money.ok) return { access: "granted", ok: false, reason: "read_failed" };
  const { cardRows, settlementRows, legacyFeeRows } = money;

  const statement = buildStatement({
    studioCurrency,
    appointments: appts.map((a) => ({ id: a.id, practitionerId: a.practitioner_id, startsAt: a.starts_at })),
    cardRows,
    settlementRows,
    legacyFeeRows,
  });

  const serviceIds = [...new Set(appts.map((a) => a.service_id).filter(Boolean))] as string[];
  const svc = serviceIds.length
    ? await readInChunks<{ id: string; name: string }>(serviceIds, (chunk) => supabase.from("services").select("id, name").eq("studio_id", studio.id).in("id", chunk))
    : { ok: true as const, rows: [] as { id: string; name: string }[] };
  const svcName = new Map(svc.ok ? svc.rows.map((s) => [s.id, s.name]) : []);

  const practitionerIds = [...new Set(appts.map((a) => a.practitioner_id).filter(Boolean))] as string[];
  const prac = practitionerIds.length
    ? await readInChunks<{ id: string; display_name: string | null }>(practitionerIds, (chunk) => supabase.from("practitioners").select("id, display_name").eq("studio_id", studio.id).in("id", chunk))
    : { ok: true as const, rows: [] as { id: string; display_name: string | null }[] };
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
    if (r.quotedTax === null) continue;
    const quoted = r.quotedTax ? r.quotedTax.subtotalCents + r.quotedTax.taxCents : r.quotedAmountCents;
    if (typeof quoted !== "number" || !Number.isInteger(quoted) || quoted < 0) continue;
    const prior = settlementQuotes[r.appointmentId];
    if (prior !== undefined && prior !== quoted) disagreeing.add(r.appointmentId);
    settlementQuotes[r.appointmentId] = quoted;
  }
  for (const id of disagreeing) delete settlementQuotes[id];

  const visitBalances: Record<string, VisitBalanceState> = {};
  const { visits } = assembleClientInputs({
    ...money,
    studioCurrency,
    timezone: studio.timezone,
    nowIso: new Date().toISOString(),
    appointments: appts.map((a) => ({ id: a.id, clientId: a.client_id ?? "", startsAt: a.starts_at, status: a.status ?? "", practitionerId: a.practitioner_id, serviceId: null, durationMinutes: null })),
    serviceNames: new Map(),
    practitionerNames: new Map(),
  });
  for (const v of visits) {
    if (v.eligibility !== "treatment") continue;
    const balance = visitBalanceState(classifyVisit(v));
    if (balance) visitBalances[v.appointmentId] = balance;
  }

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
    visitBalances,
    noPaymentVisits,
  };
}
