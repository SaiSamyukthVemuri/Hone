// Constraint: PostgREST before v16 retries 40001 without limit, so stale saves are refused with HN409 (0506, 0553).
// 40001 stays accepted while a database without 0553 can still raise it.
const STALE_SAVE_CODES: ReadonlySet<string> = new Set(["HN409", "40001"]);

export function isStaleSaveCode(code: string | undefined): boolean {
  return code !== undefined && STALE_SAVE_CODES.has(code);
}
