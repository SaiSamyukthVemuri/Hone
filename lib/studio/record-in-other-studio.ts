import type { SupabaseClient } from "@supabase/supabase-js";
import type { StudioMembershipOption } from "@/lib/supabase/queries";

export type RecordKind = "appointment" | "client";

const TABLE: Record<RecordKind, "appointments" | "clients"> = { appointment: "appointments", client: "clients" };
const PATH: Record<RecordKind, string> = { appointment: "/calendar/", client: "/clients/" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isKind(kind: unknown): kind is RecordKind {
  return kind === "appointment" || kind === "client";
}

export function recordPath(kind: unknown, id: unknown): string | null {
  if (!isKind(kind) || typeof id !== "string" || !UUID.test(id)) return null;
  return PATH[kind] + id.toLowerCase();
}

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
