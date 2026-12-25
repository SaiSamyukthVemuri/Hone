import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { redactOpsAlertDetails } from "@/lib/ops/redact";
import { dbErrorCode } from "@/lib/logging/error-class";
import { AUDIT_PAGE, auditFilter, searchText, type AuditQuery } from "@/lib/admin/audit-list";

export const ADMIN_ACTION_OUTCOMES = [
  "started",
  "succeeded",
  "failed",
  "blocked",
] as const;
export type AdminActionOutcome = (typeof ADMIN_ACTION_OUTCOMES)[number];

const SENSITIVE_KEY_RE =
  /token|secret|password|passwd|\bkey\b|api[_-]?key|url|href|card|cvc|cvv|stripe_secret|authorization|cookie|bearer|jwt|magic|email|phone|ssn|dob|address|note_text|body|payload/i;

export function sanitizeAdminAuditMetadata(
  input: Record<string, unknown> | undefined | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input && typeof input === "object") {
    for (const [k, v] of Object.entries(input)) {
      if (SENSITIVE_KEY_RE.test(k)) continue;
      if (v == null) continue;
      if (typeof v === "number" || typeof v === "boolean") out[k] = v;
      else if (typeof v === "string") out[k] = v.slice(0, 200);
    }
  }
  return redactOpsAlertDetails(out);
}

export type LogAdminActionInput = {
  actorUserId?: string | null;
  actorEmail?: string | null;
  actorRole?: string | null;
  studioId?: string | null;
  targetType: string;
  targetId?: string | null;
  action: string;
  outcome: AdminActionOutcome;
  source?: string;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
};

export async function logAdminAction(input: LogAdminActionInput): Promise<boolean> {
  try {
    const admin = createAdminClient();
    const { error } = await admin.from("admin_action_events").insert({
      actor_user_id: input.actorUserId ?? null,
      actor_email: input.actorEmail ?? null,
      actor_role: input.actorRole ?? "admin",
      studio_id: input.studioId ?? null,
      target_type: input.targetType,
      target_id: input.targetId ?? null,
      action: input.action,
      outcome: input.outcome,
      source: input.source ?? "admin",
      request_id: input.requestId ?? null,
      metadata: sanitizeAdminAuditMetadata(input.metadata),
    });
    if (error) {
      console.error(
        JSON.stringify({
          event: "admin_action_audit_log_failed",
          action: input.action,
          outcome: input.outcome,
          code: dbErrorCode(error),
          timestamp: new Date().toISOString(),
        }),
      );
    }
    return !error;
  } catch {
    console.error(
      JSON.stringify({
        event: "admin_action_audit_log_threw",
        action: input.action,
        timestamp: new Date().toISOString(),
      }),
    );
    return false;
  }
}

export type AdminActionEventRow = {
  id: string;
  createdAt: string;
  actorEmail: string | null;
  actorUserId: string | null;
  actorRole: string | null;
  studioId: string | null;
  targetType: string;
  targetId: string | null;
  action: string;
  outcome: string;
  source: string;
  metadata: Record<string, unknown>;
};

export type AuditPage = { rows: AdminActionEventRow[]; total: number; page: number; names: ReadonlyMap<string, string> | null };
const COLUMNS = "id, created_at, actor_email, actor_user_id, actor_role, studio_id, target_type, target_id, action, outcome, source, metadata";
const MOST_STUDIOS = 200;
const PAST_THE_END = "PGRST103";

export async function readAdminActionEvents(query: AuditQuery): Promise<AuditPage | null> {
  const admin = createAdminClient();
  try {
    const text = searchText(query.q);
    let matching: string[] = [];
    if (text !== "") {
      const { data, error } = await admin.from("studios").select("id").ilike("name", `%${text}%`).limit(MOST_STUDIOS);
      if (error) return null;
      matching = data.map((s) => s.id as string);
    }
    const f = auditFilter(query, matching);
    const from = (query.page - 1) * AUDIT_PAGE;
    let read = admin.from("admin_action_events").select(COLUMNS, { count: "exact" }).order("created_at", { ascending: false }).order("id", { ascending: false }).range(from, from + AUDIT_PAGE - 1);
    if (f.actions) read = read.in("action", f.actions);
    if (f.outcome) read = read.eq("outcome", f.outcome);
    if (f.studio) read = read.eq("studio_id", f.studio);
    if (f.since) read = read.gte("created_at", f.since);
    if (f.before) read = read.lt("created_at", f.before);
    if (f.any) read = read.or(f.any);
    const { data, error, count } = await read;
    if (error?.code === PAST_THE_END && query.page > 1) return await readAdminActionEvents({ ...query, page: 1 });
    if (error || !data || count === null) return null;
    const ids = [...new Set(data.map((r) => r.studio_id as string | null).filter((id) => id !== null))];
    const { data: studios, error: unnamed } = ids.length ? await admin.from("studios").select("id, name").in("id", ids) : { data: [], error: null };
    return {
      total: count, page: query.page, names: unnamed ? null : new Map(studios.map((s) => [s.id as string, s.name as string])),
      rows: data.map((r) => ({
        id: r.id as string,
        createdAt: r.created_at as string,
        actorEmail: (r.actor_email as string | null) ?? null,
        actorUserId: (r.actor_user_id as string | null) ?? null,
        actorRole: (r.actor_role as string | null) ?? null,
        studioId: (r.studio_id as string | null) ?? null,
        targetType: r.target_type as string,
        targetId: (r.target_id as string | null) ?? null,
        action: r.action as string,
        outcome: r.outcome as string,
        source: r.source as string,
        metadata: (r.metadata as Record<string, unknown>) ?? {},
      })),
    };
  } catch {
    return null;
  }
}
