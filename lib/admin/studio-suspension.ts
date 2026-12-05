import "server-only";
import { studioIsSuspended } from "@/lib/studios/suspension";
import { dbErrorCode } from "@/lib/logging/error-class";

// HON-83. Server-only command and loader behind the admin Suspend / Restore control on
// /admin/studios/[id]. Both take the SERVICE-ROLE client; the caller owns the isAdmin gate.
// The command is the 0412 database function set_studio_suspension, which writes the state and
// the who/when/why record in one transaction and replays a retried request id.

export const SUSPENSION_REASON_MIN = 3;
export const SUSPENSION_REASON_MAX = 1000;

export const SUSPENSION_OUTCOMES = [
  "suspended",
  "restored",
  "already_suspended",
  "already_active",
  "replayed",
  "not_found",
] as const;
export type SuspensionOutcome = (typeof SUSPENSION_OUTCOMES)[number];

export type SuspensionAction = "suspend" | "restore";

export type SetStudioSuspensionInput = {
  studioId: string;
  action: SuspensionAction;
  reason: string;
  requestId: string;
  actor: { userId: string; email: string };
};

export type SetStudioSuspensionResult =
  | { kind: "ok"; outcome: SuspensionOutcome; suspendedAt: string | null }
  | { kind: "error"; code: string };

type RpcClient = {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }>;
};

export async function setStudioSuspension(
  admin: unknown,
  input: SetStudioSuspensionInput,
): Promise<SetStudioSuspensionResult> {
  let res: { data: unknown; error: unknown };
  try {
    res = await (admin as RpcClient).rpc("set_studio_suspension", {
      p_studio_id: input.studioId,
      p_action: input.action,
      p_reason: input.reason,
      p_actor_user_id: input.actor.userId,
      p_actor_email: input.actor.email,
      p_request_id: input.requestId,
    });
  } catch {
    return { kind: "error", code: "transport" };
  }
  if (res.error) {
    return { kind: "error", code: dbErrorCode(res.error as { code?: string | null }) };
  }
  const row = Array.isArray(res.data) ? res.data[0] : res.data;
  const outcome = (row as { outcome?: unknown } | null | undefined)?.outcome;
  if (typeof outcome !== "string" || !(SUSPENSION_OUTCOMES as readonly string[]).includes(outcome)) {
    return { kind: "error", code: "unexpected_answer" };
  }
  const at = (row as { suspended_at?: unknown }).suspended_at;
  return {
    kind: "ok",
    outcome: outcome as SuspensionOutcome,
    suspendedAt: typeof at === "string" ? at : null,
  };
}

export type StudioLifecycleEventView = {
  action: "suspended" | "restored";
  reason: string;
  actorEmail: string;
  createdAt: string;
};

export type StudioSuspensionView =
  | { kind: "unavailable" }
  | { kind: "error" }
  | {
      kind: "ready";
      suspended: boolean;
      suspendedAt: string | null;
      events: StudioLifecycleEventView[];
    };

// Missing relation / column: 0412 is not applied to this database yet.
const NOT_APPLIED = new Set(["42P01", "42703", "PGRST205", "PGRST204"]);

type Reader = {
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): {
        maybeSingle(): PromiseLike<{ data: unknown; error: unknown }>;
        in(column: string, values: string[]): {
          order(column: string, opts: { ascending: boolean }): {
            limit(n: number): PromiseLike<{ data: unknown; error: unknown }>;
          };
        };
      };
    };
  };
};

export const SUSPENSION_HISTORY_LIMIT = 10;

/**
 * The studio's suspension state and its latest events, newest first. `select("*")` on the
 * studio row on purpose: naming suspended_at would fail with 42703 before 0412 applies, and the
 * page must keep rendering then (the control reports itself unavailable instead).
 */
export async function loadStudioSuspension(admin: unknown, studioId: string): Promise<StudioSuspensionView> {
  const db = admin as Reader;
  try {
    const [studioRes, eventsRes] = await Promise.all([
      db.from("studios").select("*").eq("id", studioId).maybeSingle(),
      db
        .from("studio_lifecycle_events")
        .select("action, reason, actor_email, created_at")
        .eq("studio_id", studioId)
        // Changes only. A request that changed nothing (already_suspended / already_active) is
        // recorded so its id can never apply later, but it is not a suspension or a restore.
        .in("outcome", ["suspended", "restored"])
        .order("created_at", { ascending: false })
        .limit(SUSPENSION_HISTORY_LIMIT),
    ]);
    if (studioRes.error || !studioRes.data) return { kind: "error" };
    if (eventsRes.error) {
      const code = dbErrorCode(eventsRes.error as { code?: string | null });
      return NOT_APPLIED.has(code) ? { kind: "unavailable" } : { kind: "error" };
    }
    const studio = studioRes.data as Record<string, unknown>;
    if (!("suspended_at" in studio)) return { kind: "unavailable" };
    const events = ((eventsRes.data ?? []) as Array<Record<string, unknown>>).map((e) => ({
      action: e.action === "suspended" ? ("suspended" as const) : ("restored" as const),
      reason: String(e.reason ?? ""),
      actorEmail: String(e.actor_email ?? ""),
      createdAt: String(e.created_at ?? ""),
    }));
    return {
      kind: "ready",
      suspended: studioIsSuspended(studio),
      suspendedAt: typeof studio.suspended_at === "string" ? studio.suspended_at : null,
      events,
    };
  } catch {
    return { kind: "error" };
  }
}

/**
 * The signed-in user's own suspended studios (0412 my_suspended_studios), through the user's
 * session client. Before 0412 applies the function does not exist: nothing can be suspended
 * then, so that is an empty list. Any other failure throws: a broken read is never "not
 * suspended" for a gate.
 */
export async function loadMySuspendedStudios(
  supabase: unknown,
): Promise<Array<{ studioId: string; studioName: string }>> {
  const { data, error } = await (supabase as RpcClient).rpc("my_suspended_studios", {});
  if (error) {
    const code = dbErrorCode(error as { code?: string | null });
    if (code === "PGRST202" || code === "42883") return [];
    throw new Error(`Failed to read studio suspension: ${code}`);
  }
  return ((data ?? []) as Array<{ studio_id: string; studio_name: string }>).map((r) => ({
    studioId: r.studio_id,
    studioName: r.studio_name,
  }));
}
