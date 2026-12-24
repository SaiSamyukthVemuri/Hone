import { MarkAllReadForm } from "./MarkAllReadForm";
import { OpenNotificationLink } from "./OpenNotificationLink";
import { Card } from "@/components/ui/card";
import { INTERACTIVE_ROW, PRESS_TRANSITION, FOCUS_RING, cx } from "@/components/ui/control-base";
import { DataDot } from "@/components/ui/data-dot";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { QuickMute } from "@/components/sounds/quick-mute";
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
  checkDisinfectantNotices,
  type DisinfectantNotice,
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
          className="rounded-lg bg-warning-surface px-4 py-3 text-sm text-warning-fg"
        >
          Couldn&apos;t check disinfectant dates. Reload to try again.
        </p>
      )}

      {disinfectantNotices.length > 0 && (
        <section aria-label="Operational alerts" className="flex flex-col gap-2">
          <SectionLabel as="h2" tone="inherit" className="text-warning-fg">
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
        <Card as="ul" padded={false} className="flex flex-col divide-y divide-line overflow-hidden rounded-xl">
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
      className="overflow-hidden rounded-xl border border-line bg-surface"
    >
      <div className="flex flex-col gap-1.5 px-4 py-3">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <p className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
            <StatusPill tone={notice.tone}>{overdue ? "Overdue" : "Due today"}</StatusPill>
            {notice.title}
          </p>
          <p className="text-xs text-fg-muted">Operational alert</p>
        </div>
        <p className="text-sm text-fg">{notice.body}</p>
        <p className="break-words text-xs text-fg-muted">
          {notice.contextLabel} · Replace by {notice.dueDate} · {notice.statusText}
        </p>
        <Link
          href={notice.href}
          className={cx("mt-1 inline-flex min-h-[44px] items-center self-start rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-surface-sunken active:bg-line", FOCUS_RING, PRESS_TRANSITION)}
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
