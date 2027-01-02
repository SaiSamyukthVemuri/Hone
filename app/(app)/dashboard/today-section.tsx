import type { ReactNode } from "react";
import { cookies } from "next/headers";
import { parseTodayView, todayViewCookieName } from "@/lib/dashboard/dashboard-choices";
import { dayOrder } from "@/lib/dashboard/day-order";
import { todayPlaceKey } from "@/lib/dashboard/today-place";
import { EditNoticeHost } from "@/app/(app)/calendar/EditAppointmentButton";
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
  const byId = new Map(rows.map((row) => [row.appt.id, row]));
  const inOrder = dayOrder(rows.map(({ appt }) => ({ id: appt.id, startsAt: appt.starts_at, endsAt: appt.ends_at, practitioner: appt.practitioner?.display_name ?? "" }))).map((id) => byId.get(id)!);
  return (
    <section id="appointments" aria-label="Appointments" className={cx("flex min-w-0 scroll-mt-20 flex-col rounded-xl border border-neutral-200 dark:border-neutral-800", PANEL_HEIGHT)}>
      <TodayList
        key={`${day}:${scope}`}
        rows={inOrder.map((row) => todayRowOf(row, now.getTime()))}
        savedView={savedView}
        isToday={isToday}
        serverNow={now.getTime()}
        placeKey={todayPlaceKey({ studioId, practitionerId, day, scope })}
      >
        <TodayHeading title={title} dateLabel={dateLabel} dayNavigation={dayNavigation} scopeChoice={scopeChoice} hasVisits={rows.length > 0} />
        {daySummary}
        <EditNoticeHost>
          {rows.length === 0 ? emptyDay : (
            <TodayRows visits={inOrder.map((row) => ({ id: row.appt.id, visit: <AppointmentRow {...row} /> }))} />
          )}
        </EditNoticeHost>
      </TodayList>
    </section>
  );
}
