import type { SupabaseClient } from "@supabase/supabase-js";
import type { StudioMembershipOption } from "@/lib/supabase/queries";

// Staff emails link to one record: a new booking opens /calendar/<id> and a portal reply opens /clients/<id>. The link
// names no studio, and both pages read only the SELECTED studio. An owner of two studios who is working in the other one
// therefore got a 404 for a real booking. This module finds the record in one of the viewer's OTHER active studios so the
// page can offer a switch instead.
//
// It discloses nothing new. The memberships are the viewer's own active ones, the read is RLS-scoped (is_studio_member),
// and the answer is only the studio's name, which the viewer already sees in the studio switcher.

export type RecordKind = "appointment" | "client";

const TABLE: Record<RecordKind, "appointments" | "clients"> = { appointment: "appointments", client: "clients" };
const PATH: Record<RecordKind, string> = { appointment: "/calendar/", client: "/clients/" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isKind(kind: unknown): kind is RecordKind {
  return kind === "appointment" || kind === "client";
}

/** The record's page, built from a fixed prefix and a strict UUID, or null. Nothing the visitor typed becomes a path. */
export function recordPath(kind: unknown, id: unknown): string | null {
  if (!isKind(kind) || typeof id !== "string" || !UUID.test(id)) return null;
  return PATH[kind] + id.toLowerCase();
}

/** The viewer's other active studio that holds this record, or null. A read error is "not found", never a guess. */
export async function findRecordInOtherStudio(
  supabase: Pick<SupabaseClient, "from">,
  input: { kind: RecordKind; id: string; currentStudioId: string | null; memberships: StudioMembershipOption[] },
): Promise<StudioMembershipOption | null> {
  if (!recordPath(input.kind, input.id)) return null;
  const others = input.memberships.filter((m) => m.studioId !== input.currentStudioId);
  if (others.length === 0) return null;
  const { data, error } = await supabase
    .from(TABLE[input.kind])
    .select("studio_id")
    .eq("id", input.id.toLowerCase())
    .in("studio_id", others.map((m) => m.studioId))
    .maybeSingle();
  if (error || !data) return null;
  const holder = (data as { studio_id: unknown }).studio_id;
  return others.find((m) => m.studioId === holder) ?? null;
}
