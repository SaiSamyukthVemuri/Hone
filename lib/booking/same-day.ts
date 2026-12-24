import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, localDateString } from "@/lib/booking/tz";
import { dbErrorCode } from "@/lib/logging/error-class";
import { SAME_DAY_ACK_FIELD, type SameDayAudience, type SameDayWarning } from "@/lib/booking/same-day-shared";

export {
  SAME_DAY_ACK_FIELD,
  SAME_DAY_CODE,
  SAME_DAY_FALLBACK_ERROR,
  type SameDayAppointment,
  type SameDayAudience,
  type SameDayWarning,
} from "@/lib/booking/same-day-shared";

export type SameDayInput = {
  studioId: string;
  clientId: string;
  timezone: string;
  proposedStart: Date;
  durationMinutes: number;
  excludeAppointmentId?: string | null;
  ack?: string | null;
  audience: SameDayAudience;
};

export type SameDayDecision =
  | { kind: "proceed" }
  | { kind: "warn"; warning: SameDayWarning };

type Row = {
  id: string;
  starts_at: string;
  duration_minutes: number;
  status: string;
  service?: { name: string | null } | { name: string | null }[] | null;
};

const MAX_ROWS = 50;

export function sameDayAck(localDate: string, ids: readonly string[]): string {
  const digest = createHash("sha256")
    .update(`${localDate}|${[...ids].sort().join(",")}`)
    .digest("base64url");
  return digest.slice(0, 22);
}

// Constraint: padded UTC window filtered by studio-local date, so DST days never drop a row.
export function sameDayWindow(proposedStart: Date, timezone: string) {
  const localDate = localDateString(proposedStart, timezone);
  return {
    localDate,
    fromIso: `${addDays(localDate, -1)}T00:00:00.000Z`,
    toIso: `${addDays(localDate, 2)}T00:00:00.000Z`,
  };
}

function serviceName(row: Row): string | null {
  const s = Array.isArray(row.service) ? row.service[0] : row.service;
  return s?.name?.trim() || null;
}

export function decideSameDay(rows: readonly Row[], input: SameDayInput): SameDayDecision {
  const { localDate } = sameDayWindow(input.proposedStart, input.timezone);
  const others = rows
    .filter((r) => r.status === "confirmed")
    .filter((r) => r.id !== input.excludeAppointmentId)
    .filter((r) => localDateString(new Date(r.starts_at), input.timezone) === localDate)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at));
  if (others.length === 0) return { kind: "proceed" };
  const ack = sameDayAck(localDate, others.map((r) => r.id));
  if (input.ack && input.ack === ack) return { kind: "proceed" };
  return {
    kind: "warn",
    warning: {
      localDate,
      timezone: input.timezone,
      proposed: { startsAt: input.proposedStart.toISOString(), durationMinutes: input.durationMinutes },
      existing: others.map((r) => ({
        startsAt: new Date(r.starts_at).toISOString(),
        durationMinutes: r.duration_minutes,
        ...(input.audience === "staff" ? { serviceName: serviceName(r) } : {}),
      })),
      ack,
    },
  };
}

// Security: callers pass a verified clientId (portal session, or staff through their own RLS client).
export async function checkSameDay(
  db: Pick<SupabaseClient, "from">,
  input: SameDayInput,
): Promise<SameDayDecision> {
  const { fromIso, toIso } = sameDayWindow(input.proposedStart, input.timezone);
  const columns =
    input.audience === "staff"
      ? "id, starts_at, duration_minutes, status, service:services(name)"
      : "id, starts_at, duration_minutes, status";
  try {
    const { data, error } = await db
      .from("appointments")
      .select(columns)
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId)
      .eq("status", "confirmed")
      .gte("starts_at", fromIso)
      .lt("starts_at", toIso)
      .order("starts_at", { ascending: true })
      .limit(MAX_ROWS);
    if (error) {
      logSameDayReadFailure(input.studioId, dbErrorCode(error));
      return { kind: "proceed" };
    }
    return decideSameDay((data ?? []) as unknown as Row[], input);
  } catch (err) {
    logSameDayReadFailure(input.studioId, err instanceof Error ? err.name : "unknown");
    return { kind: "proceed" };
  }
}

export async function checkHeldSameDay(
  db: Pick<SupabaseClient, "from">,
  input: { studioId: string; clientId: string; startsAt: string; endsAt: string; ack: string | null },
): Promise<SameDayDecision> {
  const start = new Date(input.startsAt);
  const minutes = Math.round((Date.parse(input.endsAt) - start.getTime()) / 60_000);
  if (Number.isNaN(start.getTime()) || !Number.isFinite(minutes)) return { kind: "proceed" };
  try {
    const { data, error } = await db.from("studios").select("timezone").eq("id", input.studioId).maybeSingle();
    const timezone = (data as { timezone?: string | null } | null)?.timezone;
    if (error || !timezone) {
      logSameDayReadFailure(input.studioId, error ? dbErrorCode(error) : "no_timezone");
      return { kind: "proceed" };
    }
    return checkSameDay(db, {
      studioId: input.studioId,
      clientId: input.clientId,
      timezone,
      proposedStart: start,
      durationMinutes: minutes,
      ack: input.ack,
      audience: "client",
    });
  } catch (err) {
    logSameDayReadFailure(input.studioId, err instanceof Error ? err.name : "unknown");
    return { kind: "proceed" };
  }
}

const DAY_MARGIN_MS = 25 * 3_600_000;

type DeskVisit = { appointment_id: string; client_id: string; starts_at: string; duration_minutes: number; status: string; service_name: string | null; studio_timezone: string };

// Security: only the chosen client's visits are returned; the receptionist can already read this schedule.
export async function checkDeskSameDay(
  db: Pick<SupabaseClient, "rpc">,
  input: { studioId: string; clientId: string; startsAt: string; endsAt: string; ack: string | null },
): Promise<SameDayDecision> {
  const start = Date.parse(input.startsAt);
  try {
    const { data, error } = await db.rpc("receptionist_calendar_v2", {
      p_studio_id: input.studioId,
      p_from: new Date(start - DAY_MARGIN_MS).toISOString(),
      p_to: new Date(start + DAY_MARGIN_MS).toISOString(),
    });
    if (error || !Array.isArray(data)) {
      logSameDayReadFailure(input.studioId, error ? dbErrorCode(error) : "unexpected_shape");
      return { kind: "proceed" };
    }
    const visits = (data as DeskVisit[]).filter((v) => v.client_id === input.clientId);
    if (visits.length === 0) return { kind: "proceed" };
    return decideSameDay(
      visits.map((v) => ({
        id: v.appointment_id,
        starts_at: v.starts_at,
        duration_minutes: v.duration_minutes,
        status: v.status,
        service: { name: v.service_name },
      })),
      {
        studioId: input.studioId,
        clientId: input.clientId,
        timezone: visits[0].studio_timezone,
        proposedStart: new Date(start),
        durationMinutes: Math.round((Date.parse(input.endsAt) - start) / 60_000),
        ack: input.ack,
        audience: "staff",
      },
    );
  } catch (err) {
    logSameDayReadFailure(input.studioId, err instanceof Error ? err.name : "unknown");
    return { kind: "proceed" };
  }
}

// Constraint: advisory only; a failed read books as before and logs no client data.
function logSameDayReadFailure(studioId: string, code: string | null | undefined) {
  console.error(
    JSON.stringify({
      event: "same_day_check_read_failed",
      studioId,
      code: code ?? "unknown",
      timestamp: new Date().toISOString(),
    }),
  );
}

export function sameDayAckFrom(formData: FormData): string | null {
  const v = formData.get(SAME_DAY_ACK_FIELD);
  return typeof v === "string" && v.length > 0 && v.length <= 64 ? v : null;
}
