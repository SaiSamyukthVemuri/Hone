type Rows = PromiseLike<{ data: unknown[] | null; error: unknown }>;
type Query = { eq: (column: string, value: string | boolean) => Query; limit: (n: number) => Rows };
export type GateSupabase = {
  from: (table: string) => { select: (columns: string) => Query };
  rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type GateAccount = {
  receptionist: boolean;
  receptionistKind: "row" | "invitation" | null;
  ownerInvitationStudio: string | null;
};

const UNKNOWN: GateAccount = { receptionist: true, receptionistKind: null, ownerInvitationStudio: null };

export async function readGateAccount(supabase: GateSupabase, userId: string): Promise<GateAccount> {
  try {
    const [rows, invitation] = await Promise.all([
      supabase.from("studio_receptionists").select("id").eq("user_id", userId).eq("active", true).limit(1),
      supabase.rpc("my_pending_invitation"),
    ]);
    if (rows.error || invitation.error) return UNKNOWN;
    if ((rows.data ?? []).length > 0) return { receptionist: true, receptionistKind: "row", ownerInvitationStudio: null };
    const status =
      invitation.data && typeof invitation.data === "object"
        ? (invitation.data as { status?: unknown; role?: unknown; studio_name?: unknown })
        : null;
    // Constraint: 'ambiguous' (2+ pending invitations) is not a membership; the signup command decides.
    if (status?.status === "no_invitation" || status?.status === "ambiguous")
      return { receptionist: false, receptionistKind: null, ownerInvitationStudio: null };
    if (status?.status !== "ok") return UNKNOWN;
    if (status.role === "receptionist") return { receptionist: true, receptionistKind: "invitation", ownerInvitationStudio: null };
    return {
      receptionist: false,
      receptionistKind: null,
      ownerInvitationStudio: status.role === "owner" && typeof status.studio_name === "string" ? status.studio_name : null,
    };
  } catch {
    return UNKNOWN;
  }
}
