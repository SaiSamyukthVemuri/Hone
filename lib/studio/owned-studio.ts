// The one "does this signed-in user OWN this studio" check behind every link or form that selects a named studio for its
// owner: the signup choice (app/signup/existing-actions.ts) and the Welcome to Hone link (app/(auth)/open-studio/route.ts).
// An active owner row of the user's own, read under RLS with the caller's client. A failed read is NOT ownership.

export const STUDIO_ID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type OwnerQuery = {
  select: (columns: string) => OwnerQuery;
  eq: (column: string, value: unknown) => OwnerQuery;
  maybeSingle: () => PromiseLike<{ data: unknown; error: unknown }>;
};

export async function isActiveStudioOwner(
  db: { from: (table: string) => unknown },
  userId: string,
  studioId: string,
): Promise<boolean> {
  const { data, error } = await (db.from("practitioners") as OwnerQuery)
    .select("id")
    .eq("user_id", userId)
    .eq("studio_id", studioId)
    .eq("role", "owner")
    .eq("active", true)
    .maybeSingle();
  return !error && data != null;
}
