export type CivilDate = { year: number; month: number; day: number };

const CIVIL_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})/;

export function civilDateParts(
  iso: string | null | undefined,
): CivilDate | null {
  if (typeof iso !== "string") return null;
  const m = CIVIL_DATE_RE.exec(iso.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) {
    return null;
  }
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

const DEFAULT_OPTIONS: Intl.DateTimeFormatOptions = {
  year: "numeric",
  month: "short",
  day: "numeric",
};

export const HONE_CLINICAL_DATE_LOCALE = "en-CA";

export function formatClinicalDate(
  iso: string | null | undefined,
  opts: { locale?: string | string[]; options?: Intl.DateTimeFormatOptions } = {},
): string {
  const parts = civilDateParts(iso);
  if (!parts) return "";
  const instant = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day),
  );
  const locale = opts.locale ?? HONE_CLINICAL_DATE_LOCALE;
  try {
    return instant.toLocaleDateString(locale, {
      ...DEFAULT_OPTIONS,
      ...opts.options,
      timeZone: "UTC",
    });
  } catch {
    return instant.toLocaleDateString(HONE_CLINICAL_DATE_LOCALE, {
      ...DEFAULT_OPTIONS,
      timeZone: "UTC",
    });
  }
}

export function clinicalDateInputValue(
  iso: string | null | undefined,
): string {
  const parts = civilDateParts(iso);
  if (!parts) return "";
  const mm = String(parts.month).padStart(2, "0");
  const dd = String(parts.day).padStart(2, "0");
  return `${parts.year}-${mm}-${dd}`;
}
