// Who is standing at the /no-access gate, for the paid-signup form (HON-70, Sam's rules of 6 Dec 2026).
//
// A receptionist always follows their role-specific invitation and Front Desk journey and is NEVER sent into owner signup or payment,
// whatever the state of their receptionist row (active, ended, or refused by the Front Desk gate) or of their pending invitation. Both reads
// are the signed-in user's OWN, through row security: studio_receptionists "self or owner select" (0216) and my_pending_invitation() (0141,
// the read /accept-invitation makes). Nothing here uses the service role.
//
// A failed or unexpected read answers receptionist: true, so an error never opens Checkout to a receptionist; the page then shows its
// invite-only copy. Several pending invitations ("ambiguous") also answer true, because one of them may be a receptionist's.

type Rows = PromiseLike<{ data: unknown[] | null; error: unknown }>;
type Query = { eq: (column: string, value: string) => Query; limit: (n: number) => Rows };
export type GateSupabase = {
  from: (table: string) => { select: (columns: string) => Query };
  rpc: (fn: string) => PromiseLike<{ data: unknown; error: unknown }>;
};

export type GateAccount = {
  /** Never offer owner signup or payment to this account. */
  receptionist: boolean;
  /** Why, when it is known: a receptionist row (any state) or a pending receptionist invitation. Null for a failed or ambiguous read. */
  receptionistKind: "row" | "invitation" | null;
  /** The account's ONE pending invitation is an owner's: the studio it names. */
  ownerInvitationStudio: string | null;
};

const UNKNOWN: GateAccount = { receptionist: true, receptionistKind: null, ownerInvitationStudio: null };

export async function readGateAccount(supabase: GateSupabase, userId: string): Promise<GateAccount> {
  try {
    const [rows, invitation] = await Promise.all([
      supabase.from("studio_receptionists").select("id").eq("user_id", userId).limit(1),
      supabase.rpc("my_pending_invitation"),
    ]);
    if (rows.error || invitation.error) return UNKNOWN;
    if ((rows.data ?? []).length > 0) return { receptionist: true, receptionistKind: "row", ownerInvitationStudio: null };
    const status =
      invitation.data && typeof invitation.data === "object"
        ? (invitation.data as { status?: unknown; role?: unknown; studio_name?: unknown })
        : null;
    if (status?.status === "no_invitation") return { receptionist: false, receptionistKind: null, ownerInvitationStudio: null };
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
