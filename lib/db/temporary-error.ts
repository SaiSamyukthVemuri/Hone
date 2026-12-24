const TEMPORARY_CODE = /^(08\w{3}|53\w{3}|57014|57P0[1-3]|40001|40P01|55P03|PGRST00[0-3])$/;
const TEMPORARY_MESSAGE = /fetch failed|network|timed? ?out|aborted/i;

export function isTemporaryDbError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, message } = error as { code?: unknown; message?: unknown };
  if (typeof code === "string" && code) return TEMPORARY_CODE.test(code);
  return typeof message === "string" && TEMPORARY_MESSAGE.test(message);
}
