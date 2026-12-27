import { MarkAllReadForm } from "./MarkAllReadForm";
import { HistoryRow } from "./HistoryRow";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { SectionLabel } from "@/components/ui/section-label";
import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { todayInTz } from "@/lib/booking/tz";
import {
  checkOverdueDisinfectantAlerts,
  type OverdueDisinfectantAlert,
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

  const overdueCheck = await checkOverdueDisinfectantAlerts(
    supabase,
    studio.id,
    todayInTz(studio.timezone),
  );

  const overdueAlerts = overdueCheck.status === "ok" ? overdueCheck.alerts : [];
  const disinfectantUnavailable = overdueCheck.status === "unavailable";

  const hasAnything = page > 1 || notifications.length > 0 || overdueAlerts.length > 0 || disinfectantUnavailable;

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

function OverdueDisinfectantCard({
  alert,
}: {
  alert: OverdueDisinfectantAlert;
}) {
  return (
    <li className="relative overflow-hidden rounded-lg border border-amber-300 bg-amber-50/70 dark:border-amber-800 dark:bg-amber-950/30">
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
          className="mt-1 inline-flex after:absolute after:inset-0 min-h-[44px] items-center self-start rounded-md border border-amber-400 bg-white px-3 text-sm font-medium text-amber-900 hover:bg-amber-100 dark:border-amber-700 dark:bg-neutral-950 dark:text-amber-100 dark:hover:bg-amber-950/50"
        >
          {alert.actionLabel}
        </Link>
      </div>
    </li>
  );
}
