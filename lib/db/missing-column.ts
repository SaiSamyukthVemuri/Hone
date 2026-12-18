export function isMissingColumnError(
  error: { code?: string | null; message?: string | null } | null | undefined,
  column: string,
): boolean {
  if (!error) return false;
  const code = String(error.code ?? "");
  const msg = String(error.message ?? "").toLowerCase();
  const col = column.toLowerCase();
  if (!msg.includes(col)) return false;
  return (
    code === "42703" ||
    code === "PGRST204" ||
    msg.includes("does not exist") ||
    msg.includes("could not find") ||
    msg.includes("schema cache")
  );
}

type ColumnRead = { error: { code?: string | null; message?: string | null } | null };

export async function readWithOptionalColumn<T extends ColumnRead>(
  column: string,
  attempt: (include: boolean) => PromiseLike<T>,
): Promise<T> {
  const first = await attempt(true);
  return isMissingColumnError(first.error, column) ? attempt(false) : first;
}
