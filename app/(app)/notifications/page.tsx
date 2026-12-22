import { MarkAllReadForm } from "./MarkAllReadForm";
import { OpenNotificationLink } from "./OpenNotificationLink";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SectionLabel } from "@/components/ui/section-label";
import Link from "next/link";
import { safeInAppHref } from "@/lib/notifications/safe-href";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { todayInTz } from "@/lib/booking/tz";
import {
  checkDisinfectantNotices,
  type DisinfectantNotice,
} from "@/lib/notifications/disinfectant-alerts";
import { StatusPill } from "@/components/ui/status-pill";
import { cx } from "@/components/ui/control-base";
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

  const disinfectantCheck = await checkDisinfectantNotices(
    supabase,
    studio.id,
    todayInTz(studio.timezone),
  );

  const disinfectantNotices = disinfectantCheck.status === "ok" ? disinfectantCheck.alerts : [];
  const disinfectantUnavailable = disinfectantCheck.status === "unavailable";

  const hasAnything = notifications.length > 0 || disinfectantNotices.length > 0 || disinfectantUnavailable;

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
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
        >
          Couldn&apos;t check disinfectant dates. Reload to try again.
        </p>
      )}

      {disinfectantNotices.length > 0 && (
        <section aria-label="Operational alerts" className="flex flex-col gap-2">
          <SectionLabel as="h2" tone="inherit" className="text-amber-800 dark:text-amber-300">
            Operational alerts
          </SectionLabel>
          <ul className="flex flex-col gap-2" data-testid="operational-alerts">
            {disinfectantNotices.map((a) => (
              <DisinfectantNoticeCard key={a.id} notice={a} />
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
        <Card as="ul" padded={false} className="flex flex-col divide-y divide-line overflow-hidden">
          {notifications.map((n) => (
            <NotificationRow key={n.id} notification={n} />
          ))}
        </Card>
      ) : null}
    </div>
  );
}

function DisinfectantNoticeCard({ notice }: { notice: DisinfectantNotice }) {
  const overdue = notice.state === "overdue";
  return (
    <li
      data-testid="disinfectant-notice"
      data-notice-state={notice.state}
      className={cx(
        "overflow-hidden rounded-lg border",
        overdue ? "border-danger-fg/25 bg-danger-surface/60" : "border-warning-fg/25 bg-warning-surface/60",
      )}
    >
      <div className={cx("flex flex-col gap-1.5 px-4 py-3", overdue ? "text-danger-fg" : "text-warning-fg")}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <StatusPill tone={notice.tone}>{overdue ? "Overdue" : "Due today"}</StatusPill>
            {notice.title}
          </p>
          <p className="text-[11px] uppercase tracking-wider">Operational alert</p>
        </div>
        <p className="text-sm">{notice.body}</p>
        <p className="break-words text-xs">
          {notice.contextLabel} · Replace by {notice.dueDate} · {notice.statusText}
        </p>
        <Link
          href={notice.href}
          className="mt-1 inline-flex min-h-[44px] items-center self-start rounded-md border border-current/30 bg-white px-3 text-sm font-medium hover:bg-neutral-50"
        >
          {notice.actionLabel}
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
      className={`flex flex-col gap-1 px-4 py-3 ${isUnread ? "bg-amber-50/60 dark:bg-amber-950/20" : ""}`}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">

          {isUnread && (
            <>
              <span className="sr-only">Unread. </span>
              <span
                aria-hidden
                className="mr-2 inline-block h-2 w-2 rounded-full bg-rose-600 align-middle"
              />
            </>
          )}
          {notification.title}
        </p>
        <p className="text-[11px] uppercase tracking-wider text-neutral-500">
          <FormattedDateTime iso={notification.created_at} />
        </p>
      </div>
      {notification.body && (
        <p className="text-sm text-neutral-700 dark:text-neutral-300">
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
          className="block hover:bg-neutral-50 dark:hover:bg-neutral-900"
        >
          {inner}
        </OpenNotificationLink>
      </li>
    );
  }
  return <li>{inner}</li>;
}
