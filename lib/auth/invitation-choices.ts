import { dbErrorCode } from "@/lib/logging/error-class";

export type InvitationChoice = { id: string; studioName: string; role: string };
export type InvitationChoices =
  | { status: "ok"; choices: InvitationChoice[] }
  | { status: "unavailable"; missing: boolean };

type RpcClient = {
  rpc: (fn: "my_pending_invitations") => PromiseLike<{ data: unknown; error: unknown }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isMissingFunction(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === "PGRST202" || code === "42883";
}

export function isInvitationId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

// Constraint: before 0447 this function is missing, so a read error fails closed.
export async function loadInvitationChoices(supabase: RpcClient): Promise<InvitationChoices> {
  const { data, error } = await supabase.rpc("my_pending_invitations");
  if (error) {
    console.error(
      JSON.stringify({
        event: "invitation_choices_read_failed",
        code: dbErrorCode(error),
        timestamp: new Date().toISOString(),
      }),
    );
    return { status: "unavailable", missing: isMissingFunction(error) };
  }
  if (!Array.isArray(data)) return { status: "unavailable", missing: false };
  const now = Date.now();
  const choices: InvitationChoice[] = [];
  for (const row of data as Array<Record<string, unknown>>) {
    if (!row || typeof row !== "object") continue;
    if (!isInvitationId(row.id) || typeof row.studio_name !== "string" || row.studio_name === "") continue;
    const expiresAt = typeof row.expires_at === "string" ? Date.parse(row.expires_at) : NaN;
    if (!Number.isFinite(expiresAt) || expiresAt <= now) continue;
    choices.push({
      id: row.id,
      studioName: row.studio_name,
      role: typeof row.role === "string" && row.role !== "" ? row.role : "practitioner",
    });
  }
  return { status: "ok", choices };
}
