import type { SupabaseClient } from "@supabase/supabase-js";

export type StaffRole = "owner" | "practitioner" | "receptionist";

export type StaffSignInState =
  | { state: "signed_in"; at: string }
  | { state: "never_signed_in" }
  | { state: "account_removed" }
  | { state: "unknown" };

export type StaffSignIn = {
  key: string;
  displayName: string;
  role: StaffRole;
  active: boolean;
  signIn: StaffSignInState;
};

export const STAFF_SIGN_IN_CAP = 50;
export const STAFF_LOOKUP_TIMEOUT_MS = 3_000;
const LOOKUP_CONCURRENCY = 8;

type Member = { key: string; displayName: string; role: StaffRole; active: boolean; userId: string | null };

export type StaffSignInReport = {
  staff: StaffSignIn[];
  truncated: boolean;
  unavailable: boolean;
  pendingInvites: PendingInviteCounts | null;
};

export type PendingInviteCounts = {
  owner: number;
  practitioner: number;
  receptionist: number;
  total: number;
  truncated: boolean;
};

async function loadPendingInviteCounts(admin: SupabaseClient, studioId: string): Promise<PendingInviteCounts | null> {
  try {
    const { data, error } = await admin
      .from("pending_invitations")
      .select("role")
      .eq("studio_id", studioId)
      .eq("status", "pending")
      .gt("expires_at", new Date().toISOString())
      .limit(STAFF_SIGN_IN_CAP + 1);
    if (error) return null;
    const rows = (data ?? []) as Array<{ role: string | null }>;
    const truncated = rows.length > STAFF_SIGN_IN_CAP;
    const counts: PendingInviteCounts = { owner: 0, practitioner: 0, receptionist: 0, total: 0, truncated };
    for (const r of truncated ? rows.slice(0, STAFF_SIGN_IN_CAP) : rows) {
      counts.total += 1;
      if (r.role === "owner") counts.owner += 1;
      else if (r.role === "receptionist") counts.receptionist += 1;
      else counts.practitioner += 1;
    }
    return counts;
  } catch {
    return null;
  }
}

export function signInState(userId: string | null, lookup: { ok: true; lastSignInAt: string | null } | { ok: false }): StaffSignInState {
  if (userId === null) return { state: "account_removed" };
  if (!lookup.ok) return { state: "unknown" };
  if (lookup.lastSignInAt === null) return { state: "never_signed_in" };
  return Number.isFinite(Date.parse(lookup.lastSignInAt)) ? { state: "signed_in", at: lookup.lastSignInAt } : { state: "unknown" };
}

async function lookupLastSignIn(
  admin: SupabaseClient,
  userId: string,
): Promise<{ ok: true; lastSignInAt: string | null } | { ok: false; timedOut?: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<{ ok: false; timedOut: true }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, timedOut: true }), STAFF_LOOKUP_TIMEOUT_MS);
    });
    const answer = (async () => {
      const { data, error } = await admin.auth.admin.getUserById(userId);
      if (error || !data?.user) return { ok: false as const };
      const v = (data.user as { last_sign_in_at?: string | null }).last_sign_in_at;
      return { ok: true as const, lastSignInAt: typeof v === "string" && v.length > 0 ? v : null };
    })();
    return await Promise.race([answer, timeout]);
  } catch {
    return { ok: false };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function loadAccountSignIns(admin: SupabaseClient, userIds: Iterable<string>) {
  const ids = [...new Set(userIds)];
  let next = 0;
  const found = new Map<string, StaffSignInState>();

  async function readAccounts() {
    while (next < ids.length) {
      const id = ids[next++];
      const result = await lookupLastSignIn(admin, id);
      found.set(id, signInState(id, result));
      if (!result.ok && result.timedOut) return;
    }
  }
  await Promise.all(Array.from({ length: Math.min(ids.length, LOOKUP_CONCURRENCY) }, readAccounts));
  return found;
}

export async function loadStaffSignIns(admin: SupabaseClient, studioId: string): Promise<StaffSignInReport> {
  let members: Member[];
  try {
    const [pracs, recs] = await Promise.all([
      admin
        .from("practitioners")
        .select("id, display_name, role, active, user_id")
        .eq("studio_id", studioId)
        .order("created_at", { ascending: true })
        .limit(STAFF_SIGN_IN_CAP + 1),
      admin
        .from("studio_receptionists")
        .select("id, display_name, active, user_id")
        .eq("studio_id", studioId)
        .order("created_at", { ascending: true })
        .limit(STAFF_SIGN_IN_CAP + 1),
    ]);
    if (pracs.error || recs.error) return { staff: [], truncated: false, unavailable: true, pendingInvites: null };
    members = [
      ...((pracs.data ?? []) as Array<{ id: string; display_name: string; role: string; active: boolean; user_id: string | null }>).map((p) => ({
        key: `p:${p.id}`,
        displayName: p.display_name,
        role: (p.role === "owner" ? "owner" : "practitioner") as StaffRole,
        active: p.active === true,
        userId: p.user_id,
      })),
      ...((recs.data ?? []) as Array<{ id: string; display_name: string; active: boolean; user_id: string | null }>).map((r) => ({
        key: `r:${r.id}`,
        displayName: r.display_name,
        role: "receptionist" as StaffRole,
        active: r.active === true,
        userId: r.user_id,
      })),
    ];
  } catch {
    return { staff: [], truncated: false, unavailable: true, pendingInvites: null };
  }

  const pendingInvites = await loadPendingInviteCounts(admin, studioId);

  const truncated = members.length > STAFF_SIGN_IN_CAP;
  members = members.slice(0, STAFF_SIGN_IN_CAP);

  const ids = members.map((member) => member.userId).filter((id): id is string => id !== null);
  const found = await loadAccountSignIns(admin, ids);

  return {
    staff: members.map((m) => ({
      key: m.key,
      displayName: m.displayName,
      role: m.role,
      active: m.active,
      signIn: m.userId === null ? { state: "account_removed" } : (found.get(m.userId) ?? { state: "unknown" }),
    })),
    truncated,
    unavailable: false,
    pendingInvites,
  };
}
