import "server-only";

type ServerSupabase = Awaited<
  ReturnType<typeof import("@/lib/supabase/server").createClient>
>;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | null | undefined): boolean {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

export type ProbeLotValidation =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

export async function validateProbeLotId(
  supabase: ServerSupabase,
  studioId: string,
  raw: string | null | undefined,
): Promise<ProbeLotValidation> {
  const trimmed = (raw ?? "").trim();
  if (trimmed.length === 0) return { ok: true, value: null };
  if (!isUuid(trimmed)) {
    return { ok: false, error: "That probe lot reference is invalid." };
  }
  const { data, error } = await supabase
    .from("probe_lots")
    .select("id")
    .eq("id", trimmed)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) {
    return { ok: false, error: "Could not verify the probe lot. Please try again." };
  }
  if (!data) {
    return {
      ok: false,
      error: "That probe lot isn’t in your studio’s inventory.",
    };
  }
  return { ok: true, value: trimmed };
}
