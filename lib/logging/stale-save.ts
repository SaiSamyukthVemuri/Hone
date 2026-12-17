// Constraint: PostgREST before v16 retries 40001 forever; stale saves raise HN409, 40001 kept until 0553.
const STALE_SAVE_CODES: ReadonlySet<string> = new Set(["HN409", "40001"]);

export function isStaleSaveCode(code: string | undefined): boolean {
  return code !== undefined && STALE_SAVE_CODES.has(code);
}
