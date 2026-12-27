import { redirect } from "next/navigation";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { dbErrorCode } from "@/lib/logging/error-class";
import { scopeNotificationsToViewer } from "@/lib/notifications/owner-only-events";
import { resolveDestination, type Destination } from "@/lib/notifications/resolve-destination";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import type { PractitionerNotification } from "@/lib/types/database";

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const NOTE: Record<Exclude<Destination["kind"], "open">, string | null> = {
  details: null,
  gone: "The record this was about is not available any more.",
  failed: "The record this is about did not open. Reload to try again.",
};

export default async function NotificationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const isOwner = practitioner.role === "owner";
  const supabase = await createClient();
  const { data, error } = UUID.test(id)
    ? await scopeNotificationsToViewer(
        supabase
          .from("practitioner_notifications")
          .select("id, event_type, title, body, appointment_id, client_id, href, dedupe_key, created_at")
          .eq("studio_id", studio.id)
          .eq("id", id),
        isOwner,
        practitioner.id,
      ).maybeSingle()
    : { data: null, error: null };
  if (error) throw new Error(`Failed to load the notification: ${dbErrorCode(error)}`);
  const notification = data as PractitionerNotification | null;
  const all = (
    <PendingLink href="/notifications" pendingLabel="Opening Notifications…" className={buttonClasses({ variant: "secondary", className: "self-start" })}>
      View all notifications
    </PendingLink>
  );

  if (!notification) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="This notification is not available" />
        {all}
      </div>
    );
  }

  const destination = await resolveDestination(
    supabase,
    { studioId: studio.id, timezone: studio.timezone, userId: practitioner.user_id, isOwner },
    notification,
  );
  if (destination.kind === "open") redirect(destination.href);
  const note = NOTE[destination.kind];

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={notification.title} />
      <Card as="article" className="flex flex-col gap-3">
        {notification.body ? <p className="whitespace-pre-wrap break-words text-sm text-fg">{notification.body}</p> : null}
        <p className="text-xs text-fg-muted"><FormattedDateTime iso={notification.created_at} /></p>
        {note ? <p role="status" className="text-sm text-fg-muted">{note}</p> : null}
      </Card>
      {all}
    </div>
  );
}
