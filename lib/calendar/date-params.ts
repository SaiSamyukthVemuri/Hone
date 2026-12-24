const DATE_PARAM = /^20\d{2}-\d{2}(-\d{2})?$/;

export function calendarDateParam(raw: unknown): string | undefined {
  if (typeof raw !== "string" || !DATE_PARAM.test(raw)) return undefined;
  const date = raw.length === 7 ? `${raw}-01` : raw;
  const parsed = new Date(`${date}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : undefined;
}
