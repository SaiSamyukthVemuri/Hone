import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllRows, type PageResult } from "@/lib/export/paginate";
import { dbErrorCode } from "@/lib/logging/error-class";
import { loadAccountSignIns } from "../staff-sign-in";
import type { StudioRole } from "./definitions";

const BATCH = 100;

function unread(reason: unknown) {
  return { data: null, error: { code: dbErrorCode(reason), message: "Could not read the studio team." } };
}
type Member = { member_id: string; member_kind: "practitioner" | "receptionist" };
type Place = { id: string; studio_id: string; user_id: string | null; created_at: string; role?: string };
export type ClosedPersonRow = { id: string; studio_id: string; person: string; role: StudioRole; joined_at: string; last_used_at: string | null; last_used_unread: boolean };

// Constraint: a suspension switches every place off and lists who comes back; they are still its people.
export async function readClosedPeople(admin: SupabaseClient): Promise<PageResult<ClosedPersonRow>> {
  const members = await fetchAllRows<Member>(async (a, b) => await admin.from("hone_studio_closure_members").select("member_id, member_kind, hone_studio_closures!inner(studio_id)")
    .is("hone_studio_closures.ended_at", null).order("member_id").order("member_kind").range(a, b) as unknown as PageResult<Member>, { rowKey: (row) => row.member_kind + row.member_id });
  if (!members.data || members.error) return unread(members.error);
  const places: (Place & { user_id: string; role: StudioRole })[] = [];
  for (const [kind, table, columns] of [["practitioner", "practitioners", "id, studio_id, user_id, created_at, role"], ["receptionist", "studio_receptionists", "id, studio_id, user_id, created_at"]] as const) {
    const ids = members.data.filter((m) => m.member_kind === kind).map((m) => m.member_id);
    for (let i = 0; i < ids.length; i += BATCH) {
      const { data, error } = await admin.from(table).select(columns).in("id", ids.slice(i, i + BATCH)).eq("active", false) as unknown as PageResult<Place>;
      if (!data || error) return unread(error);
      for (const row of data) if (row.user_id) places.push({ ...row, user_id: row.user_id, role: kind === "receptionist" ? kind : row.role === "owner" ? "owner" : "practitioner" });
    }
  }
  const accounts = await loadAccountSignIns(admin, places.map((row) => row.user_id));
  return { error: null, data: places.map((row) => {
    const signIn = accounts.get(row.user_id);
    return { id: row.id, studio_id: row.studio_id, person: row.user_id, role: row.role, joined_at: row.created_at, last_used_at: signIn?.state === "signed_in" ? signIn.at : null, last_used_unread: signIn?.state !== "signed_in" && signIn?.state !== "never_signed_in" };
  }) };
}
