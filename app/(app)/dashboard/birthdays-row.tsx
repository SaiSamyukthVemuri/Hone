import Link from "next/link";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { resolveBirthdayColor } from "@/lib/birthday-colors";
import type { getClientBirthdaysForMonth } from "@/lib/clients/birthday-queries";
import type { BirthdayReminderColor } from "@/lib/types/database";

export type Birthdays = Awaited<ReturnType<typeof getClientBirthdaysForMonth>>;

const PLACE = "min-w-0 overflow-hidden rounded-xl border border-line bg-surface lg:order-first lg:col-span-2";
const WAIT_MS = 250;

// Constraint: a slow birthday read never holds the day back.
export async function birthdaysInTime(read: Promise<Birthdays>): Promise<Birthdays | null | "late"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => { timer = setTimeout(() => resolve("late"), WAIT_MS); });
  try {
    return await Promise.race([read.catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

type RowProps = { today: string; accentColor: BirthdayReminderColor };

export async function LateBirthdays({ later, ...row }: RowProps & { later: Promise<Birthdays> }) {
  return <BirthdaysRow {...row} birthdays={await later.catch(() => null)} />;
}

export function BirthdaysPlace({ birthdays, later, ...row }: RowProps & { birthdays: Birthdays | null | "late"; later: Promise<Birthdays> }) {
  if (birthdays !== "late") return <BirthdaysRow {...row} birthdays={birthdays} />;
  return (
    <Suspense fallback={<div aria-busy="true" data-testid="dashboard-birthdays-pending" className={cx(PLACE, "flex h-[46px] items-center px-4")}><Skeleton className="h-4 w-48" /></div>}>
      <LateBirthdays {...row} later={later} />
    </Suspense>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function BirthdaysRow({ birthdays, today, accentColor }: RowProps & { birthdays: Birthdays | null }) {
  if (birthdays?.length === 0) return null;
  const todayDay = Number(today.slice(8, 10));
  const accent = resolveBirthdayColor(accentColor);
  const ordered = birthdays && [...birthdays.filter((b) => b.day === todayDay), ...birthdays.filter((b) => b.day !== todayDay)];
  return (
    <section data-testid="dashboard-birthdays" aria-labelledby="birthdays-heading" className={PLACE}>
      <div className="flex min-h-[44px] items-center overflow-x-auto overscroll-x-contain [scrollbar-width:thin]">
        <h2 id="birthdays-heading" className="shrink-0 bg-surface py-1.5 pr-3 pl-4 text-sm font-semibold sm:sticky sm:left-0 sm:z-10">Birthdays this month</h2>
        {!ordered ? (
          <p className="shrink-0 pr-4 text-sm text-fg-muted">Could not be loaded just now. Reload to try again.</p>
        ) : (
          <ul className="flex shrink-0 items-center gap-2 py-1.5 pr-4">
            {ordered.map((b) => (
              <li key={b.id} className={cx("relative flex h-8 shrink-0 items-center gap-x-2 rounded-md border px-2.5", accent.card)}>
                <Link href={`/clients/${b.id}?tab=personal`} prefetch={false} className={cx("max-w-56 truncate rounded-sm text-sm font-medium after:absolute after:inset-x-0 after:-inset-y-1.5 hover:underline", FOCUS_RING)}>
                  {b.name}
                </Link>
                <span className={cx("text-xs tabular-nums", accent.mutedText)}>{`${MONTHS[b.month - 1] ?? ""} ${b.day}`}</span>
                {b.day === todayDay && <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium", accent.badge)}>Today</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
