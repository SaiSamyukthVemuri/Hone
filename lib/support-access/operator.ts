import "server-only";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { dbErrorCode } from "@/lib/logging/error-class";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { supportHistory, type SupportHistory, type SupportPart, type SupportState } from "./support";

export type ScheduleRow = { starts_at: string; ends_at: string; status: string; practitioner: string | null };
export type MessageRow = { channel: "email" | "text"; purpose: string; status: string; skip_reason: string | null; created_at: string };
export type SettingsData = {
  services: { name: string; default_duration_minutes: number; price_cents: number | null; active: boolean }[];
  hours: { day_of_week: number; is_open: boolean; open_time: string | null; close_time: string | null }[];
  studio: Record<string, number | boolean | null>;
};
export type PartData = { schedule: { rows: ScheduleRow[] }; settings: SettingsData; messages: { rows: MessageRow[] } };
export type OpenedPart =
  | { status: "open"; endsAt: string; timezone: string; data: PartData[SupportPart] }
  | { status: Exclude<SupportState, "open"> | "not_found" | "other_operator" | "part_not_allowed" | "failed" };

const failed = (command: string, code: string) => console.error(JSON.stringify({ event: "support_access_failed", command, code, timestamp: new Date().toISOString() }));

export async function readSupportHistory(studioId: string, before: string | null): Promise<SupportHistory | null> {
  await requirePlatformAdmin();
  const { data, error } = await createAdminClient().rpc("hone_support_history", { p_studio: studioId, p_before: before });
  try {
    if (error) throw error;
    return supportHistory(data);
  } catch (reason) {
    failed("hone_support_history", dbErrorCode(reason));
    return null;
  }
}

// Constraint: null means unknown, never closed; a studio has one open access, so the newest page always has it.
export async function supportStillOpen(studioId: string, sessionId: string): Promise<boolean | null> {
  const history = await readSupportHistory(studioId, null);
  return history && history.sessions.some((session) => session.id === sessionId && session.state === "open");
}

// Security: the command alone decides if a part may be read, and writes down that it was opened.
export async function openSupportPart(studioId: string, sessionId: string, part: SupportPart): Promise<OpenedPart> {
  const user = await requirePlatformAdmin();
  const { data, error } = await createAdminClient().rpc("open_support_part", {
    p_studio: studioId, p_session: sessionId, p_part: part, p_actor: user.id, p_actor_email: user.email,
  });
  const answer = data as { status?: string; ends_at?: string; timezone?: string; data?: PartData[SupportPart] } | null;
  if (error || !answer?.status) {
    failed("open_support_part", dbErrorCode(error));
    return { status: "failed" };
  }
  if (answer.status !== "open") return { status: answer.status as Exclude<OpenedPart["status"], "open"> };
  return { status: "open", endsAt: answer.ends_at!, timezone: answer.timezone!, data: answer.data! };
}
