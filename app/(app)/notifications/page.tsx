import { MarkAllReadForm } from "./MarkAllReadForm";
import { OpenNotificationLink } from "./OpenNotificationLink";
import { Card } from "@/components/ui/card";
import { INTERACTIVE_ROW, PRESS_TRANSITION, FOCUS_RING, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SectionLabel } from "@/components/ui/section-label";
import { StatusPill } from "@/components/ui/status-pill";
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
          <MarkAllReadForm action={markAllNotificationsAsReadAction} unreadCount={unreadCount} />
        }
      />

      {disinfectantUnavailable && (
        <p
          role="status"
          data-testid="disinfectant-check-unavailable"
          className="rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg"
        >
          Couldn&apos;t check disinfectant dates. Reload to try again.
        </p>
      )}

      {overdueAlerts.length > 0 && (
        <section aria-label="Operational alerts" className="flex flex-col gap-2">
          <SectionLabel as="h2" tone="inherit" className="text-warning-fg">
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
    <li className="overflow-hidden rounded-xl border border-line bg-surface">
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
            <StatusPill tone="danger">Overdue</StatusPill>
            {alert.title}
          </p>
          <p className="text-xs text-fg-muted">
            Operational alert
          </p>
        </div>
        <p className="text-sm text-fg">
          {alert.body}
        </p>
        <p className="break-words text-xs text-fg-muted">
          {alert.contextLabel} · Replace by {alert.dueDate} · {alert.daysOverdueText}
        </p>
        <Link
          href={alert.href}
          className={cx("mt-1 inline-flex min-h-[44px] items-center self-start rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-surface-sunken active:bg-line", FOCUS_RING, PRESS_TRANSITION)}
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
