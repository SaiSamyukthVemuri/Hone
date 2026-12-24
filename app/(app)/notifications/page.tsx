import { MarkAllReadForm } from "./MarkAllReadForm";
import { HistoryRow } from "./HistoryRow";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PRESS_TRANSITION, FOCUS_RING, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SectionLabel } from "@/components/ui/section-label";
import { StatusPill } from "@/components/ui/status-pill";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { todayInTz } from "@/lib/booking/tz";
import {
  checkDisinfectantNotices,
  type DisinfectantNotice,
} from "@/lib/notifications/disinfectant-alerts";
import { markAllNotificationsAsReadAction } from "./actions";
import type { PractitionerNotification } from "@/lib/types/database";
import { dbErrorCode } from "@/lib/logging/error-class";
import { safeLog } from "@/lib/logging/safe-log";

const PAGE_SIZE = 100;
const pageHref = (page: number) => (page === 1 ? "/notifications" : `/notifications?page=${page}`);

export default async function NotificationsPage({ searchParams }: { searchParams: Promise<{ page?: string | string[] }> }) {
  const requested = Number((await searchParams).page ?? 1);
  const page = Number.isSafeInteger(requested) && requested >= 1 && requested <= 10_000 ? requested : 1;
  const from = (page - 1) * PAGE_SIZE;
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const supabase = await createClient();
  const { data, error } = await scopeNotificationsToViewer(
    supabase
      .from("practitioner_notifications")
      .select(
        "id, title, body, read_at, created_at",
      )
      .eq("studio_id", studio.id),
    practitioner.role === "owner",
    practitioner.id,
  )
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, from + PAGE_SIZE);
  if (error) {
    throw new Error(`Failed to load notifications: ${dbErrorCode(error)}`);
  }
  const rows = (data ?? []) as Pick<PractitionerNotification, "id" | "title" | "body" | "read_at" | "created_at">[];
  const notifications = rows.slice(0, PAGE_SIZE);
  const hasOlder = rows.length > PAGE_SIZE;
  const unreadIds = notifications.filter((n) => n.read_at == null).map((n) => n.id);
  const newestShown = notifications[0]?.created_at ?? "";
  const { data: olderUnread, error: olderError } = page === 1 && hasOlder && unreadIds.length === 0
    ? await scopeNotificationsToViewer(
        supabase.from("practitioner_notifications").select("id").eq("studio_id", studio.id).is("read_at", null).lte("created_at", newestShown),
        practitioner.role === "owner",
        practitioner.id,
      ).limit(1)
    : { data: null, error: null };
  if (olderError) safeLog.warn("[notifications]", { event: "older_unread_read_failed", code: dbErrorCode(olderError) });
  const unreadCount = unreadIds.length || (olderError ? 1 : olderUnread?.length ?? 0);

  const disinfectantCheck = await checkDisinfectantNotices(
    supabase,
    studio.id,
    todayInTz(studio.timezone),
  );

  const disinfectantNotices = disinfectantCheck.status === "ok" ? disinfectantCheck.alerts : [];
  const disinfectantUnavailable = disinfectantCheck.status === "unavailable";

  const hasAnything = page > 1 || notifications.length > 0 || disinfectantNotices.length > 0 || disinfectantUnavailable;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Notifications"
        description={`Operational alerts, new bookings, cancellations, and reschedules across ${studio.name}.`}
        action={
          page === 1 ? <MarkAllReadForm action={markAllNotificationsAsReadAction.bind(null, newestShown)} unreadCount={unreadCount} shownIds={unreadIds} /> : null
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
            <HistoryRow key={n.id} notification={n} />
          ))}
        </Card>
      ) : null}
      {page > 1 || hasOlder ? (
        <nav aria-label="Notification pages" className="flex flex-wrap gap-2">
          {page > 1 ? <PendingLink href={pageHref(page - 1)} pendingLabel="Opening newer notifications…" className={buttonClasses({ variant: "secondary" })}>Newer</PendingLink> : null}
          {hasOlder ? <PendingLink href={pageHref(page + 1)} pendingLabel="Opening older notifications…" className={buttonClasses({ variant: "secondary" })}>Older</PendingLink> : null}
        </nav>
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
      className="relative overflow-hidden rounded-xl border border-line bg-surface"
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
          className={cx("mt-1 inline-flex after:absolute after:inset-0 min-h-[44px] items-center self-start rounded-md border border-line-strong bg-surface px-3 text-sm font-medium text-fg hover:bg-surface-sunken active:bg-line", FOCUS_RING, PRESS_TRANSITION)}
        >
          {notice.actionLabel}
        </Link>
      </div>
    </li>
  );
}
