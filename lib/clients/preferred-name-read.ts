import { isMissingColumnError } from "@/lib/db/missing-column";

export const PREFERRED_NAME_COLUMN = "preferred_name";

type ReadResult = { error: { code?: string | null; message?: string | null } | null };

export async function readWithPreferredName<T extends ReadResult>(
  attempt: (includePreferred: boolean) => PromiseLike<T>,
): Promise<T> {
  const first = await attempt(true);
  if (isMissingColumnError(first.error, PREFERRED_NAME_COLUMN)) return attempt(false);
  return first;
}

export function preferredNameColumn(includePreferred: boolean): string {
  return includePreferred ? `${PREFERRED_NAME_COLUMN}, ` : "";
}
