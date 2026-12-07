import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { isNewClientWaitlistEnabled } from "@/lib/booking/new-client-waitlist";

export type NewClientAdmissionMode = "open" | "waitlist" | "closed";
export type NewClientAdmissionSource = "persisted" | "legacy_bridge";

export type NewClientAdmission =
  | { ok: true; mode: NewClientAdmissionMode; source: NewClientAdmissionSource }
  | { ok: false };

export const NEW_CLIENT_ADMISSION_MODES: readonly NewClientAdmissionMode[] = [
  "open",
  "waitlist",
  "closed",
] as const;

export function isNewClientAdmissionMode(
  v: unknown,
): v is NewClientAdmissionMode {
  return (
    typeof v === "string" &&
    (NEW_CLIENT_ADMISSION_MODES as readonly string[]).includes(v)
  );
}

function envForcesWaitlist(studioSlug: string | null | undefined): boolean {
  return isNewClientWaitlistEnabled(studioSlug);
}

export function resolveAdmission(input: {
  storedMode: string | null | undefined;
  storedSetAt: string | null | undefined;
  readFailed: boolean;
  studioSlug: string | null | undefined;
}): NewClientAdmission {
  if (input.readFailed) return { ok: false };

  const envWaitlist = envForcesWaitlist(input.studioSlug);

  if (input.storedMode != null && !isNewClientAdmissionMode(input.storedMode)) {
    return { ok: false };
  }

  if (input.storedMode == null) {
    return {
      ok: true,
      mode: envWaitlist ? "waitlist" : "open",
      source: "legacy_bridge",
    };
  }

  if (input.storedSetAt != null) {
    return { ok: true, mode: input.storedMode, source: "persisted" };
  }

  if (input.storedMode === "open" && envWaitlist) {
    return { ok: true, mode: "waitlist", source: "legacy_bridge" };
  }
  return { ok: true, mode: input.storedMode, source: "legacy_bridge" };
}

export async function getNewClientAdmissionMode(studio: {
  id: string;
  slug: string | null;
}): Promise<NewClientAdmission> {
  let storedMode: string | null = null;
  let storedSetAt: string | null = null;
  let readFailed = false;
  try {
    const admin = createAdminClient();
    const { data, error } = await admin
      .from("studios")
      // TWO columns, and the second is not decoration: `set_at` is the only
      // thing that separates an owner's deliberate `open` from 0204's
      // backfilled default, and the legacy bridge may escalate one but not the
      // other. Still narrowly scoped - no other studio column is read.
      .select("new_client_admission_mode, new_client_admission_mode_set_at")
      .eq("id", studio.id)
      .maybeSingle();
    if (error) {
      if (isMissingColumn(error)) {
        storedMode = null;
        storedSetAt = null;
      } else {
        readFailed = true;
      }
    } else {
      const row = data as {
        new_client_admission_mode?: string | null;
        new_client_admission_mode_set_at?: string | null;
      } | null;
      if (row == null) {
        readFailed = true;
      } else {
        storedMode = row.new_client_admission_mode ?? null;
        storedSetAt = row.new_client_admission_mode_set_at ?? null;
      }
    }
  } catch {
    readFailed = true;
  }
  return resolveAdmission({
    storedMode,
    storedSetAt,
    readFailed,
    studioSlug: studio.slug,
  });
}

function isMissingColumn(error: { code?: string; message?: string }): boolean {
  return (
    error?.code === "42703" ||
    /new_client_admission_mode/i.test(error?.message ?? "")
  );
}

export const NEW_CLIENT_ADMISSION_REFUSAL_CODE = "new_client_admission_closed" as const;
export const NEW_CLIENT_ADMISSION_CLOSED_REFUSAL =
  "This studio is not accepting new-client bookings right now.";

export function newClientAdmissionLegacyBridgeWaitlist(
  studioSlug: string | null | undefined,
): boolean {
  return envForcesWaitlist(studioSlug);
}

export function newClientAdmissionIsCutOver(a: NewClientAdmission): boolean {
  return a.ok && a.source === "persisted";
}

export function newClientAdmissionRefusesOutright(
  a: NewClientAdmission,
): boolean {
  return !a.ok || a.mode === "closed";
}

export type ClosedInvitedRule = "applied" | "absent" | "unreadable";

const MARKER_ABSENT_CODES = new Set(["PGRST202", "42883"]);

export async function readClosedInvitedBookingRule(): Promise<ClosedInvitedRule> {
  try {
    const { data, error } = await createAdminClient().rpc("waitlist_closed_invited_booking_enabled");
    if (error) return MARKER_ABSENT_CODES.has(error.code) ? "absent" : "unreadable";
    return data === true ? "applied" : "unreadable";
  } catch {
    return "unreadable";
  }
}

export function newClientAdmissionRefusesInvitedBooking(
  a: NewClientAdmission,
  rule: ClosedInvitedRule,
): boolean {
  if (!a.ok) return true;
  return a.mode === "closed" && rule !== "applied";
}

export function newClientAdmissionInvitedRefusalKind(
  a: NewClientAdmission,
  rule: ClosedInvitedRule,
): "closed" | "unreadable" | null {
  if (!newClientAdmissionRefusesInvitedBooking(a, rule)) return null;
  if (!a.ok) return "unreadable";
  return rule === "absent" ? "closed" : "unreadable";
}

export async function invitedBookingRefusalKind(
  a: NewClientAdmission,
): Promise<"closed" | "unreadable" | null> {
  const rule: ClosedInvitedRule = a.ok && a.mode === "closed" ? await readClosedInvitedBookingRule() : "absent";
  return newClientAdmissionInvitedRefusalKind(a, rule);
}

export function newClientMayBook(a: NewClientAdmission): boolean {
  return a.ok && a.mode === "open";
}

export function newClientMayJoinWaitlist(a: NewClientAdmission): boolean {
  return a.ok && a.mode === "waitlist";
}

export {
  publicNewClientSurface,
  publicBookFormSurface,
} from "@/lib/booking/new-client-admission-surface";
export type {
  PublicNewClientSurface,
  PublicBookFormSurface,
} from "@/lib/booking/new-client-admission-surface";
