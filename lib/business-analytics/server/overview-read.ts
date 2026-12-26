import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { localDateString, utcInstantFromLocal } from "@/lib/booking/tz";
import { APPOINTMENT_READ_CAP, readAppointmentsKeyset, readMoneyForAppointments } from "@/lib/finance/statement-money-read";
import { timed } from "@/lib/observability/perf-timing";
import { createClient } from "@/lib/supabase/server";
import type { Studio } from "@/lib/types/database";

import { FORMER_TEAM_MEMBER_LABEL, UNNAMED_TEAM_MEMBER_LABEL } from "../copy";
import type { FigureRead } from "../figure";
import { readClientNames } from "./client-names-read";
import { readReferralSources } from "./referral-sources-read";
import type { ClientChip, ClientSort } from "../clients-table";
import type { NameLookup } from "../named-clients";
import { buildOverview, candidateClientIds, type FollowThroughData, type HistoryData, type OverviewView, type PractitionerInfo, type WindowData } from "../overview-model";
import { parseOverviewParams, type OverviewParams, type RawParams } from "../overview-params";
import { resolvePeriod, windowInstants, type PeriodWindow, type ResolvedPeriod } from "../period";
import type { PriceEvidenceClass } from "../service-value";
import { ALL_PRACTITIONERS } from "../visit-metrics";

export const CLASSES_READ: readonly PriceEvidenceClass[] = ["recorded_at_visit"];

export type OverviewRead =
  | { access: "refused" }
  | { access: "granted"; ok: false; reason: "bad_request" | "read_failed"; notices: string[] }
  | { access: "granted"; ok: false; reason: "period_invalid"; notices: string[]; params: OverviewParams; practitionerOptions: PractitionerOption[] }
  | { access: "granted"; ok: true; view: OverviewView; params: OverviewParams; notices: string[]; practitionerOptions: PractitionerOption[] };

export type PractitionerOption = { id: string; label: string };

type ApptRead = Awaited<ReturnType<typeof readAppointmentsKeyset>>;

async function windowFrom(supabase: SupabaseClient, studioId: string, appts: ApptRead): Promise<FigureRead<WindowData>> {
  if (!appts.ok) return { ok: false, reason: appts.reason === "too_many_appointments" ? "too_many_appointments" : "read_failed" };
  const money = await timed("analytics.money", () => readMoneyForAppointments(supabase, studioId, appts.rows.map((a) => a.id)));
  return {
    ok: true,
    value: {
      appointments: appts.rows,
      money: money.ok ? { ok: true, value: { cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows } } : { ok: false, reason: "read_failed" },
    },
  };
}

function historyFrom(r: ApptRead): FigureRead<HistoryData> {
  return r.ok ? { ok: true, value: { appointments: r.rows } } : readFailure(r.reason);
}

function followThroughFrom(past: ApptRead, future: ApptRead): FigureRead<FollowThroughData> {
  if (!past.ok) return readFailure(past.reason);
  if (!future.ok) return readFailure(future.reason);
  return { ok: true, value: { past: past.rows, future: future.rows } };
}

async function readLifetimeHistory(supabase: SupabaseClient, studioId: string, history: FigureRead<HistoryData>, current: ApptRead): Promise<FigureRead<WindowData>> {
  if (!history.ok) return { ok: false, reason: history.reason };
  const periodClients = current.ok ? new Set(current.rows.map((a) => a.clientId)) : null;
  const appointments = periodClients ? history.value.appointments.filter((a) => periodClients.has(a.clientId)) : history.value.appointments;
  const money = await timed("analytics.money", () => readMoneyForAppointments(supabase, studioId, appointments.map((a) => a.id)));
  if (!money.ok) return readFailure("read_failed");
  return { ok: true, value: { appointments, money: { ok: true, value: { cardRows: money.cardRows, settlementRows: money.settlementRows, legacyFeeRows: money.legacyFeeRows } } } };
}

async function sourcesFor(supabase: SupabaseClient, studioId: string, current: ApptRead): Promise<FigureRead<ReadonlyMap<string, string | null>>> {
  if (!current.ok) return readFailure(current.reason);
  return readReferralSources(supabase, studioId, current.rows.map((a) => a.id));
}

const readFailure = (reason: "read_failed" | "too_many_appointments"): { ok: false; reason: "read_failed" | "too_many_appointments" } => ({ ok: false, reason });

export type AppointmentReadStrategy = "shared" | "separate" | "period_only";
type ApptSets = { current: ApptRead; comparison: ApptRead; history: ApptRead; past: ApptRead; future: ApptRead };

export async function readSetsSeparately(supabase: SupabaseClient, studioId: string, timezone: string, period: ResolvedPeriod, now: Date): Promise<ApptSets> {
  const cw = windowInstants(period.current, timezone);
  const pw = windowInstants(period.comparison, timezone);
  const nowIso = now.toISOString();
  const [current, comparison, history, past, future] = await Promise.all([
    readAppointmentsKeyset(supabase, studioId, { startUtc: cw.startUtc, endUtc: cw.endUtc }),
    readAppointmentsKeyset(supabase, studioId, { startUtc: pw.startUtc, endUtc: pw.endUtc }),
    readAppointmentsKeyset(supabase, studioId, { endUtc: cw.startUtc }),
    readAppointmentsKeyset(supabase, studioId, { endUtc: nowIso }),
    readAppointmentsKeyset(supabase, studioId, { startUtc: nowIso }),
  ]);
  return { current, comparison, history, past, future };
}

async function readPeriodOnly(supabase: SupabaseClient, studioId: string, timezone: string, period: ResolvedPeriod): Promise<ApptSets> {
  const [current, comparison] = await Promise.all([period.current, period.comparison].map((w) => readAppointmentsKeyset(supabase, studioId, windowInstants(w, timezone))));
  const notRead = readFailure("read_failed");
  return { current: current!, comparison: comparison!, history: notRead, past: notRead, future: notRead };
}

export async function loadNoNextBooking(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  now: Date,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<{ access: "refused" } | { access: "granted"; figure: OverviewView["noNextBooking"] }> {
  if (practitioner.role !== "owner") return { access: "refused" };
  const supabase = supabaseClient ?? (await createClient());
  const nowIso = now.toISOString();
  const resolved = resolvePeriod({ kind: "month_to_date", today: localDateString(now, studio.timezone) });
  if (!resolved.ok) return { access: "granted", figure: { available: false, reason: "read_failed" } };
  const [past, future] = await Promise.all([
    readAppointmentsKeyset(supabase, studio.id, { endUtc: nowIso }),
    readAppointmentsKeyset(supabase, studio.id, { startUtc: nowIso }),
  ]);
  const notRead = readFailure("read_failed");
  const view = buildOverview({
    timezone: studio.timezone,
    currency: null,
    nowIso,
    period: resolved.period,
    filter: ALL_PRACTITIONERS,
    current: { ok: true, value: { appointments: [], money: notRead } },
    comparison: notRead,
    practitioners: [],
    history: notRead,
    followThrough: followThroughFrom(past, future),
    classesRead: CLASSES_READ,
  });
  return { access: "granted", figure: view.noNextBooking };
}

const SUB_MILLISECOND = /\.\d{3}\d*[1-9]/;

export async function readSetsShared(supabase: SupabaseClient, studioId: string, timezone: string, period: ResolvedPeriod, now: Date): Promise<ApptSets | null> {
  const all = await readAppointmentsKeyset(supabase, studioId, {});
  if (!all.ok) return null;
  const at = new Map<string, number>();
  for (const a of all.rows) {
    const t = Date.parse(a.startsAt);
    if (!Number.isFinite(t) || SUB_MILLISECOND.test(a.startsAt)) return null;
    at.set(a.id, t);
  }
  const cw = windowInstants(period.current, timezone);
  const pw = windowInstants(period.comparison, timezone);
  const nowIso = now.toISOString();
  if ([cw.startUtc, cw.endUtc, pw.startUtc, pw.endUtc].some((i) => !Number.isFinite(Date.parse(i)))) return null;
  const cut = (startUtc?: string, endUtc?: string): ApptRead => {
    const lo = startUtc === undefined ? -Infinity : Date.parse(startUtc);
    const hi = endUtc === undefined ? Infinity : Date.parse(endUtc);
    return { ok: true, rows: all.rows.filter((a) => (at.get(a.id) as number) >= lo && (at.get(a.id) as number) < hi) };
  };
  return { current: cut(cw.startUtc, cw.endUtc), comparison: cut(pw.startUtc, pw.endUtc), history: cut(undefined, cw.startUtc), past: cut(undefined, nowIso), future: cut(nowIso, undefined) };
}

function optionsFor(rows: ReadonlyArray<{ id: string; displayName: string | null; active: boolean }>, params: OverviewParams): PractitionerOption[] {
  const options = rows
    .filter((p) => p.active)
    .map((p) => ({ id: p.id, label: p.displayName && p.displayName.trim() ? p.displayName.trim() : UNNAMED_TEAM_MEMBER_LABEL }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  const chosen = params.practitioner.kind === "one" ? params.practitioner.practitionerId : null;
  if (chosen !== null && !options.some((o) => o.id === chosen)) options.push({ id: chosen, label: FORMER_TEAM_MEMBER_LABEL });
  return options;
}

export async function loadOverview(
  practitioner: { readonly role: string },
  studio: Pick<Studio, "id" | "timezone">,
  studioCurrency: string | null,
  raw: RawParams,
  opts: { strict: boolean; names?: boolean; clients?: { sort: ClientSort; chip: ClientChip; page: number }; sources?: boolean; appointmentReads?: AppointmentReadStrategy },
  now: Date,
  supabaseClient: SupabaseClient | undefined = undefined,
): Promise<OverviewRead> {
  if (practitioner.role !== "owner") return { access: "refused" };
  const supabase = supabaseClient ?? (await createClient());

  const [people, appointmentCount] = await Promise.all([
    timed("analytics.people", () => readStudioPractitioners(supabase, studio.id)),
    (opts.appointmentReads ?? "shared") !== "shared" ? Promise.resolve(null) : countAppointments(supabase, studio.id),
  ]);
  if (!people.ok) return { access: "granted", ok: false, reason: "read_failed", notices: [] };

  const parsed = parseOverviewParams(raw, { strict: opts.strict, practitionerIds: new Set(people.rows.map((p) => p.id)) });
  if (!parsed.ok) return { access: "granted", ok: false, reason: "bad_request", notices: [] };

  const resolved = resolvePeriod({
    kind: parsed.params.periodKind,
    today: localDateString(now, studio.timezone),
    from: parsed.params.from,
    to: parsed.params.to,
    customComparison: parsed.params.compare,
  });
  if (!resolved.ok) {
    if (opts.strict) return { access: "granted", ok: false, reason: "bad_request", notices: [] };
    return { access: "granted", ok: false, reason: "period_invalid", notices: [...parsed.notices, `The dates were not accepted (${resolved.error.replace(/_/g, " ")}).`], params: parsed.params, practitionerOptions: optionsFor(people.rows, parsed.params) };
  }
  const period: ResolvedPeriod = resolved.period;

  const strategy = (opts.appointmentReads ?? "shared") === "shared" && !(appointmentCount !== null && appointmentCount >= APPOINTMENT_READ_CAP) ? "shared" : "separate";
  const sets = await timed("analytics.appointments", async () => opts.appointmentReads === "period_only" ? readPeriodOnly(supabase, studio.id, studio.timezone, period) : (strategy === "shared" ? await readSetsShared(supabase, studio.id, studio.timezone, period, now) : null) ?? (await readSetsSeparately(supabase, studio.id, studio.timezone, period, now)));
  const history = historyFrom(sets.history);
  const followThrough = followThroughFrom(sets.past, sets.future);
  const [current, comparison, lifetimeHistory, sources, names] = await Promise.all([
    windowFrom(supabase, studio.id, sets.current),
    windowFrom(supabase, studio.id, sets.comparison),
    opts.clients ? readLifetimeHistory(supabase, studio.id, history, sets.current) : Promise.resolve(undefined),
    opts.sources ? sourcesFor(supabase, studio.id, sets.current) : Promise.resolve(undefined),
    opts.names === false
      ? Promise.resolve<NameLookup>({ ok: false })
      : timed("analytics.names", () => readClientNames(supabase, studio.id, candidateClientIds({
          timezone: studio.timezone,
          period,
          filter: parsed.params.practitioner,
          current: historyFrom(sets.current),
        }))),
  ]);
  const input = {
    timezone: studio.timezone,
    currency: studioCurrency,
    nowIso: now.toISOString(),
    period,
    filter: parsed.params.practitioner,
    current,
    comparison,
    history,
    followThrough,
    practitioners: people.rows,
    classesRead: CLASSES_READ,
  };
  const clients = opts.clients && lifetimeHistory ? { ...opts.clients, lifetimeHistory } : undefined;
  const view = await timed("analytics.build", async () => buildOverview({ ...input, names, clients, ...(sources ? { sources } : {}) }));
  const practitionerOptions = optionsFor(people.rows, parsed.params);
  return { access: "granted", ok: true, view, params: parsed.params, notices: parsed.notices, practitionerOptions };
}

export const PRACTITIONER_PAGE_CAP = 1000;

async function countAppointments(supabase: SupabaseClient, studioId: string): Promise<number | null> {
  const { count, error } = await supabase.from("appointments").select("id", { count: "exact", head: true }).eq("studio_id", studioId);
  return error || typeof count !== "number" ? null : count;
}

async function readStudioPractitioners(supabase: SupabaseClient, studioId: string): Promise<{ ok: true; rows: PractitionerInfo[] } | { ok: false }> {
  const { data, error } = await supabase.from("practitioners").select("id, display_name, active").eq("studio_id", studioId).limit(PRACTITIONER_PAGE_CAP);
  if (error || !data || data.length >= PRACTITIONER_PAGE_CAP) return { ok: false };
  return { ok: true, rows: (data as { id: string; display_name: string | null; active: boolean }[]).map((r) => ({ id: r.id, displayName: r.display_name, active: r.active === true })) };
}
