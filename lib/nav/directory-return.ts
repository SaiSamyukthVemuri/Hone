const DIRECTORY_RETURN_RE = /^\/clients(\?[A-Za-z0-9_=&%.,+-]*)?$/;
const MAX_LENGTH = 512;

export function sanitizeDirectoryReturnTo(
  value: string | string[] | null | undefined,
): string | null {
  const v = Array.isArray(value) ? value[0] : value;
  if (typeof v !== "string" || v.length > MAX_LENGTH) return null;
  return DIRECTORY_RETURN_RE.test(v) ? v : null;
}
