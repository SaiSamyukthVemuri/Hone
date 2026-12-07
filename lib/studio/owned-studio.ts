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
