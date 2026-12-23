import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { dayOrder } from "@/lib/dashboard/today-list";
import { parseTodayView, todayViewCookieName } from "@/lib/dashboard/dashboard-choices";
import { todayPlaceKey } from "@/lib/dashboard/today-place";
import { cx } from "@/components/ui/control-base";
import { AppointmentRow, todayRowOf, type AppointmentRowProps } from "./appointment-row";
import { PANEL_HEIGHT } from "./panel-height";
import { TodayHeading, TodayRows } from "./today-controls";
import { TodayList } from "./today-list";

export async function TodaySection({ rows, studioId, practitionerId, day, scope, isToday, now, title, dateLabel, dayNavigation, scopeChoice, daySummary, emptyDay }: {
  rows: readonly AppointmentRowProps[];
  studioId: string;
  practitionerId: string;
  day: string;
  scope: string;
  isToday: boolean;
  now: Date;
  title: ReactNode;
  dateLabel: ReactNode;
  dayNavigation: ReactNode;
  scopeChoice: ReactNode;
  daySummary: ReactNode;
  emptyDay: ReactNode;
}) {
  const savedView = parseTodayView((await cookies()).get(todayViewCookieName(practitionerId))?.value);
  const facts = dayOrder(rows.map((row) => todayRowOf(row, now.getTime())), isToday);
  const byId = new Map(rows.map((row) => [row.appt.id, row]));
  return (
    <section id="appointments" aria-label="Appointments" className={cx("flex min-w-0 scroll-mt-20 flex-col rounded-xl border border-neutral-200 dark:border-neutral-800", PANEL_HEIGHT)}>
      <TodayList
        key={`${day}:${scope}`}
        rows={facts}
        savedView={savedView}
        isToday={isToday}
        waitingFor={rows.some((row) => row.isOwner) ? "check out" : "finish"}
        serverNow={now.getTime()}
        placeKey={todayPlaceKey({ studioId, practitionerId, day, scope })}
      >
        <TodayHeading title={title} dateLabel={dateLabel} dayNavigation={dayNavigation} scopeChoice={scopeChoice} />
        {daySummary}
        {rows.length === 0 ? emptyDay : (
          <TodayRows visits={facts.map(({ id }) => ({ id, visit: <AppointmentRow {...byId.get(id)!} /> }))} />
        )}
      </TodayList>
    </section>
  );
}
