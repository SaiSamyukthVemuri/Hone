import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { addDays, localDateString } from "@/lib/booking/tz";
import { dbErrorCode } from "@/lib/logging/error-class";

// HON-301: a second same-day appointment for one client is usually an accident, so each booking
// and reschedule command warns before committing. The warning never blocks: "Keep both" resubmits
// with the acknowledgement this module issued.

export const SAME_DAY_ACK_FIELD = "same_day_ack";
export const SAME_DAY_CODE = "same_day";
export const SAME_DAY_FALLBACK_ERROR =
  "There's already another appointment on this day. Choose another time, or confirm to keep both.";

export type SameDayAudience = "client" | "staff";

export type SameDayAppointment = {
  startsAt: string;
  durationMinutes: number;
  serviceName?: string | null;
};

export type SameDayWarning = {
  localDate: string;
  timezone: string;
  proposed: { startsAt: string; durationMinutes: number };
  existing: SameDayAppointment[];
  ack: string;
};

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

// Constraint: the window is padded a day each side and filtered by the studio-local date, so a
// DST day (23 or 25 hours) or a zone whose midnight is skipped can never drop or add a row.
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

// Security: the caller must already hold a verified identity for clientId (a portal session, or a
// staff session reading through its own RLS client). The query is keyed on that id and studio only.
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

// A held visit: the studio's timezone is read here, and the duration is the hold's own span.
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

// Constraint: advisory only. A failed read books as before and logs no client data.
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
