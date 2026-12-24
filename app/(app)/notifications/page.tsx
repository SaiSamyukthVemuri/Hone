import { MarkAllReadForm } from "./MarkAllReadForm";
import { OpenNotificationLink } from "./OpenNotificationLink";
import { Card } from "@/components/ui/card";
import { INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { QuickMute } from "@/components/sounds/quick-mute";
import { SectionLabel } from "@/components/ui/section-label";
import Link from "next/link";
import { safeInAppHref } from "@/lib/notifications/safe-href";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { todayInTz } from "@/lib/booking/tz";
import {
  checkOverdueDisinfectantAlerts,
  type OverdueDisinfectantAlert,
} from "@/lib/notifications/disinfectant-alerts";
import { markAllNotificationsAsReadAction } from "./actions";
import type { PractitionerNotification } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";

const NOTIFICATION_LIST_LIMIT = 100;

export default async function NotificationsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const supabase = await createClient();
  const { data, error } = await scopeNotificationsToViewer(
    supabase
      .from("practitioner_notifications")
      .select(
        "id, studio_id, practitioner_id, event_type, title, body, appointment_id, client_id, href, read_at, created_at",
      )
      .eq("studio_id", studio.id),
    practitioner.role === "owner",
    practitioner.id,
  )
    .order("created_at", { ascending: false })
    .limit(NOTIFICATION_LIST_LIMIT);
  if (error) {
    throw new Error(`Failed to load notifications: ${dbErrorCode(error)}`);
  }
  const notifications = (data ?? []) as PractitionerNotification[];
  const unreadCount = notifications.filter((n) => n.read_at == null).length;

  const overdueCheck = await checkOverdueDisinfectantAlerts(
    supabase,
    studio.id,
    todayInTz(studio.timezone),
  );

  const overdueAlerts = overdueCheck.status === "ok" ? overdueCheck.alerts : [];
  const disinfectantUnavailable = overdueCheck.status === "unavailable";

  const hasAnything = notifications.length > 0 || overdueAlerts.length > 0 || disinfectantUnavailable;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Notifications"
        description={`Operational alerts, new bookings, cancellations, and reschedules across ${studio.name}.`}
        action={
          <div className="flex flex-wrap items-center gap-1">
            <MarkAllReadForm action={markAllNotificationsAsReadAction} unreadCount={unreadCount} />
            <QuickMute />
          </div>
        }
      />

      {disinfectantUnavailable && (
        <p
          role="status"
          data-testid="disinfectant-check-unavailable"
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
        >
          Couldn&apos;t check disinfectant dates. Reload to try again.
        </p>
      )}

      {overdueAlerts.length > 0 && (
        <section aria-label="Operational alerts" className="flex flex-col gap-2">
          <SectionLabel as="h2" tone="inherit" className="text-amber-800 dark:text-amber-300">
            Operational alerts
          </SectionLabel>
          <ul className="flex flex-col gap-2" data-testid="operational-alerts">
            {overdueAlerts.map((a) => (
              <OverdueDisinfectantCard key={a.id} alert={a} />
            ))}
          </ul>
        </section>
      )}

      {!hasAnything ? (
        <EmptyState
          headingLevel={2}
          title="No notifications yet."
          description="Operational alerts and new bookings, cancellations, and reschedules will show up here."
        />
      ) : notifications.length > 0 ? (
        <Card as="ul" padded={false} className="flex flex-col divide-y divide-line overflow-hidden rounded-xl">
          {notifications.map((n) => (
            <NotificationRow key={n.id} notification={n} />
          ))}
        </Card>
      ) : null}
    </div>
  );
}

function OverdueDisinfectantCard({
  alert,
}: {
  alert: OverdueDisinfectantAlert;
}) {
  return (
    <li className="overflow-hidden rounded-lg border border-amber-300 bg-amber-50/70 dark:border-amber-800 dark:bg-amber-950/30">
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium text-amber-900 dark:text-amber-100">
            <span className="rounded bg-amber-200 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-900 dark:bg-amber-800 dark:text-amber-100">
              Overdue
            </span>
            {alert.title}
          </p>
          <p className="text-[11px] uppercase tracking-wider text-amber-700 dark:text-amber-300">
            Operational alert
          </p>
        </div>
        <p className="text-sm text-amber-900/90 dark:text-amber-100/90">
          {alert.body}
        </p>
        <p className="break-words text-xs text-amber-800 dark:text-amber-200">
          {alert.contextLabel} · Replace by {alert.dueDate} · {alert.daysOverdueText}
        </p>
        <Link
          href={alert.href}
          className="mt-1 inline-flex min-h-[44px] items-center self-start rounded-md border border-amber-400 bg-white px-3 text-sm font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-neutral-950 dark:text-amber-100 dark:hover:bg-amber-950/50"
        >
          {alert.actionLabel}
        </Link>
      </div>
    </li>
  );
}

function NotificationRow({
  notification,
}: {
  notification: PractitionerNotification;
}) {
  const isUnread = notification.read_at == null;
  const inner = (
    <div
      className="flex flex-col gap-1 px-4 py-3"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className={cx("min-w-0 break-words text-sm text-fg", isUnread && "font-semibold")}>

          {isUnread && (
            <>
              <span className="sr-only">Unread. </span>
              <DataDot tone="result" className="mr-2 align-middle" />
            </>
          )}
          {notification.title}
        </p>
        <p className="text-xs text-fg-muted">
          <FormattedDateTime iso={notification.created_at} />
        </p>
      </div>
      {notification.body && (
        <p className="break-words text-sm text-fg-muted">
          {notification.body}
        </p>
      )}
    </div>
  );
  const href = safeInAppHref(notification.href);
  if (href) {
    return (
      <li>
        <OpenNotificationLink
          id={notification.id}
          href={href}
          unread={isUnread}
          className={cx("block", INTERACTIVE_ROW)}
        >
          {inner}
        </OpenNotificationLink>
      </li>
    );
  }
  return <li>{inner}</li>;
}
