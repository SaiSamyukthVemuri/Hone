import { resolveBirthdayColor } from "@/lib/birthday-colors";
import type { BirthdayReminderColor } from "@/lib/types/database";

type Props = {
  dateOfBirth: string | null;
  studioToday: { month: number; day: number };
  accentColor: BirthdayReminderColor;
};

const MONTHS: ReadonlyArray<string> = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function parseMonthDay(
  dob: string | null,
): { month: number; day: number } | null {
  if (!dob) return null;
  const parts = dob.split("-");
  if (parts.length !== 3) return null;
  const month = parseInt(parts[1], 10);
  const day = parseInt(parts[2], 10);
  if (!Number.isFinite(month) || !Number.isFinite(day)) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return { month, day };
}

export function ClientBirthdayCard({
  dateOfBirth,
  studioToday,
  accentColor,
  variant = "section",
}: Props & { variant?: "section" | "row" }) {
  const md = parseMonthDay(dateOfBirth);
  const storedYear = dateOfBirth ? parseInt(dateOfBirth.slice(0, 4), 10) : NaN;
  const realYear =
    Number.isFinite(storedYear) &&
    storedYear >= 1900 &&
    storedYear <= new Date().getFullYear()
      ? storedYear
      : null;
  const accent = resolveBirthdayColor(accentColor);

  const isToday =
    md != null && md.month === studioToday.month && md.day === studioToday.day;
  const isThisMonth = md != null && md.month === studioToday.month && !isToday;

  if (variant === "row") {
    return (
      <div data-testid="profile-birthday" className="flex items-start justify-between gap-3 text-xs">
        <dt className="text-fg-muted">Birthday</dt>
        <dd className="flex flex-col items-end gap-1 text-right font-medium">
          {md ? `${MONTHS[md.month - 1].slice(0, 3)} ${md.day}${realYear ? `, ${realYear}` : ""}` : "Not recorded"}
          {(isToday || isThisMonth) && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${accent.badge}`}>
              {isToday ? "Birthday today" : "Birthday month"}
            </span>
          )}
        </dd>
      </div>
    );
  }

  return (
    <section>
      <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
        Birthday
      </h2>
      {md ? (
        <p className="mt-2 text-sm text-neutral-800 dark:text-neutral-200">
          {MONTHS[md.month - 1]} {md.day}
          {realYear ? `, ${realYear}` : ""}
        </p>
      ) : (
        <p className="mt-2 text-sm text-neutral-500">Not added yet.</p>
      )}

      {isToday && (
        <div
          className={`mt-2 flex items-center gap-2 rounded-md border px-3 py-2 ${accent.card}`}
        >
          <span
            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${accent.badge}`}
          >
            Today
          </span>
          <p
            className={`text-xs font-semibold uppercase tracking-wider ${accent.strongText}`}
          >
            Birthday today
          </p>
        </div>
      )}
      {isThisMonth && (
        <div className={`mt-2 rounded-md border px-3 py-2 ${accent.card}`}>
          <p
            className={`text-xs font-semibold uppercase tracking-wider ${accent.strongText}`}
          >
            Birthday month
          </p>
          <p className={`mt-0.5 text-xs ${accent.strongText}`}>
            Wish them a happy birth month.
          </p>
        </div>
      )}
    </section>
  );
}
