import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import {
  requirePractitionerWithStudio,
  getPractitionersForStudio,
} from "@/lib/supabase/queries";
import type {
  PendingInvitation,
  Practitioner,
} from "@/lib/types/database";
import { InviteForm } from "./InviteForm";
import {
  removePractitionerAction,
  resendInvitationAction,
  revokeInvitationAction,
} from "./actions";
import {
  RECENT_INVITATION_HISTORY_MS,
  RECENT_INVITATION_HISTORY_ROWS,
  listTeamInvitations,
  type ListedInvitation,
} from "@/lib/team/invitation-plan";
import { ReceptionistActiveForm } from "./ReceptionistActiveForm";
import { ConfirmActionForm } from "@/components/confirm-action-form";
import { setReceptionistActiveAction } from "./receptionist-actions";

type ReceptionistRow = { id: string; display_name: string; email: string | null; active: boolean };

async function getReceptionists(studioId: string): Promise<ReceptionistRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_receptionists")
    .select("id, display_name, email, active")
    .eq("studio_id", studioId)
    .order("active", { ascending: false })
    .order("display_name", { ascending: true });
  if (error) throw new Error(`Failed to load the front desk team: ${dbErrorCode(error)}`);
  return (data ?? []) as ReceptionistRow[];
}
import { dbErrorCode } from "@/lib/logging/error-class";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { shouldShowReviewLink } from "@/lib/appointments/review-link";
import { readReceptionistInvites } from "@/lib/team-seats/front-desk-rollout";

function relativeTime(iso: string): string {
  const then = new Date(iso).getTime();
  const now = Date.now();
  const seconds = Math.max(0, Math.floor((now - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} month${months === 1 ? "" : "s"} ago`;
  const years = Math.floor(days / 365);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}

async function getPendingInvitations(
  studioId: string,
): Promise<ListedInvitation[]> {
  const supabase = await createClient();
  const now = new Date();
  const [pending, recent] = await Promise.all([
    supabase
      .from("pending_invitations")
      .select("*")
      .eq("studio_id", studioId)
      .eq("status", "pending")
      .order("created_at", { ascending: false }),
    supabase
      .from("pending_invitations")
      .select("*")
      .eq("studio_id", studioId)
      .neq("status", "pending")
      .gte("created_at", new Date(now.getTime() - RECENT_INVITATION_HISTORY_MS).toISOString())
      .order("created_at", { ascending: false })
      .limit(RECENT_INVITATION_HISTORY_ROWS),
  ]);
  const error = pending.error ?? recent.error;
  if (error)
    throw new Error(`Failed to load invitations: ${dbErrorCode(error)}`);
  return listTeamInvitations(
    [...(pending.data ?? []), ...(recent.data ?? [])] as PendingInvitation[],
    now,
  );
}

export default async function TeamSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();

  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can manage the team.</OwnerOnlyNotice>;
  }

  const [practitioners, invitations, receptionists, receptionistInvites] = await Promise.all([
    getPractitionersForStudio(studio.id),
    getPendingInvitations(studio.id),
    getReceptionists(studio.id),
    readReceptionistInvites(studio.id),
  ]);

  const showReviewLink = await shouldShowReviewLink(studio.id);

  return (
    <div className="flex flex-col gap-12">
      <p id="team-live" role="status" aria-live="polite" className="sr-only" />
      <CurrentPractitioners
        practitioners={practitioners}
        currentPractitionerId={practitioner.id}
        showReviewLink={showReviewLink}
      />

      <section className="flex flex-col gap-4">
        <div>
          <h2 id="invite-practitioner" className="scroll-mt-24 text-xl font-medium">
            Invite a practitioner
          </h2>
          <p className="mt-1 text-sm text-neutral-500">
            We don&rsquo;t send the email automatically. Share the message we
            give you with your teammate. They sign in with the same email and
            join your studio.
          </p>
        </div>
        <InviteForm receptionistInvites={receptionistInvites} />
      </section>

      <PendingInvitations invitations={invitations} />

      <FrontDesk receptionists={receptionists} />
    </div>
  );
}

function FrontDesk({ receptionists }: { receptionists: ReceptionistRow[] }) {
  const active = receptionists.filter((r) => r.active).length;
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 id="front-desk" tabIndex={-1} className="scroll-mt-24 text-xl font-medium outline-none">
          Front desk
        </h2>
        <p className="mt-1 text-sm text-neutral-500">
          Receptionists see the schedule and client contact details.
          They never see treatment records, clinical notes, images or payments, and they are never booked as a
          practitioner.
          {receptionists.length === 0 ? " No receptionists yet." : ` ${active} active.`}
        </p>
      </div>
      {receptionists.length > 0 && (
        <ul className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {receptionists.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{r.display_name}</span>
                  <span className="rounded-full bg-neutral-100 px-2 py-0.5 text-xs text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300">
                    receptionist
                  </span>
                  {!r.active && <span className="text-xs text-neutral-500">inactive</span>}
                </div>
                {r.email && <div className="truncate text-xs text-neutral-500">{r.email}</div>}
              </div>
              {r.active ? (
                <ConfirmActionForm
                  action={setReceptionistActiveAction}
                  fields={{ id: r.id, active: "false" }}
                  triggerLabel="Deactivate"
                  triggerAriaLabel={`Deactivate ${r.display_name}`}
                  title={`Deactivate ${r.display_name}?`}
                  description={`${r.display_name} will lose access to the front desk and the schedule until you reactivate them. Nothing is deleted.`}
                  confirmLabel="Deactivate"
                  busyLabel="Deactivating…"
                  afterSuccess={{ focusId: "front-desk", announceId: "team-live", message: `${r.display_name} was deactivated.` }}
                />
              ) : (
                <ReceptionistActiveForm action={setReceptionistActiveAction} receptionistId={r.id} name={r.display_name} active={false} announceId="team-live" />
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-neutral-500">
        Invite a receptionist above by choosing the Receptionist role. They sign in with that email and land on the front desk.
      </p>
    </section>
  );
}

function CurrentPractitioners({
  practitioners,
  currentPractitionerId,
  showReviewLink,
}: {
  showReviewLink: boolean;
  practitioners: Practitioner[];
  currentPractitionerId: string;
}) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 id="practitioners" tabIndex={-1} data-settings-heading className="scroll-mt-24 text-xl font-medium outline-none">
          Practitioners
        </h2>
        <p className="mt-1 text-sm text-neutral-500">
          {practitioners.length === 1
            ? "Just you."
            : `${practitioners.length} active.`}
        </p>
        {showReviewLink && (
          <p className="mt-2 text-sm">
            <Link
              href="/calendar/check-practitioner"
              data-testid="team-review-assignments"
              className="font-medium underline underline-offset-2"
            >
              Review practitioner assignments
            </Link>
            <span className="text-neutral-500"> to check who is recorded on open appointments.</span>
          </p>
        )}
        <p className="mt-2 text-xs text-neutral-500">
          <Link
            href="/calendar/check-practitioner"
            data-testid="team-review-assignments-quiet"
            className="underline underline-offset-2"
          >
            Practitioner assignment review
          </Link>
        </p>
      </div>
      <ul className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
        {practitioners.map((p) => {
          const isSelf = p.id === currentPractitionerId;
          return (
            <li
              key={p.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">
                    {p.display_name}
                    {isSelf && (
                      <span className="ml-2 text-xs text-neutral-500">
                        (You)
                      </span>
                    )}
                  </span>
                  <RoleBadge role={p.role} />
                </div>
                <div className="truncate text-xs text-neutral-500">
                  {p.email}
                </div>
              </div>
              {p.role !== "owner" && !isSelf && (
                <ConfirmActionForm
                  action={removePractitionerAction}
                  fields={{ id: p.id }}
                  triggerLabel="Remove"
                  triggerAriaLabel={`Remove ${p.display_name}`}
                  title={`Remove ${p.display_name} from the team?`}
                  description={`${p.display_name} will be deactivated and lose access to this studio. Their existing appointments and records are kept.`}
                  confirmLabel="Remove"
                  busyLabel="Removing…"
                  afterSuccess={{ focusId: "practitioners", announceId: "team-live", message: `${p.display_name} was removed from the team.` }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function PendingInvitations({
  invitations,
}: {
  invitations: ListedInvitation[];
}) {
  const expiredCount = invitations.filter((i) => i.expired).length;
  const waitingCount = invitations.length - expiredCount;
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 id="pending-invitations" tabIndex={-1} className="scroll-mt-24 text-xl font-medium outline-none">
          Pending invitations
        </h2>
        <p className="mt-1 text-sm text-neutral-500">
          {invitations.length === 0
            ? "Nothing pending."
            : expiredCount === 0
              ? `${waitingCount} waiting.`
              : `${waitingCount} waiting, ${expiredCount} expired.`}
        </p>
      </div>
      {invitations.length > 0 && (
        <ul className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {invitations.map(({ invitation: inv, expired }) => (
            <li
              key={inv.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{inv.email}</span>
                  <RoleBadge role={inv.role} />
                  {expired && <ExpiredBadge />}
                </div>
                <div className="text-xs text-neutral-500">
                  {inv.display_name ? (
                    inv.display_name
                  ) : (
                    <em>no name set</em>
                  )}
                  {" · invited "}
                  {relativeTime(inv.created_at)}
                  {expired && " · this invitation has expired, so it no longer works"}
                </div>
              </div>
              {inv.expires_at != null && (
                <ConfirmActionForm
                  action={resendInvitationAction}
                  fields={{ id: inv.id }}
                  triggerLabel={expired ? "Invite again" : "Resend"}
                  triggerAriaLabel={expired ? `Invite ${inv.email} again` : `Resend the invitation to ${inv.email}`}
                  title={expired ? "Invite them again?" : "Resend this invitation?"}
                  description={`We email ${inv.email} again, and the invitation works for 14 days from now.`}
                  confirmLabel={expired ? "Invite again" : "Resend invitation"}
                  busyLabel="Sending…"
                  afterSuccess={{ focusId: "pending-invitations", announceId: "team-live", message: `The invitation for ${inv.email} was sent again.` }}
                />
              )}
              {inv.status === "pending" && (
                <ConfirmActionForm
                  action={revokeInvitationAction}
                  fields={{ id: inv.id }}
                  triggerLabel="Revoke"
                  triggerAriaLabel={`Revoke the invitation for ${inv.email}`}
                  title="Revoke this invitation?"
                  description={`The invitation sent to ${inv.email} will stop working, so they can no longer join the studio with it. You can invite them again later.`}
                  confirmLabel="Revoke invitation"
                  busyLabel="Revoking…"
                  afterSuccess={{ focusId: "pending-invitations", announceId: "team-live", message: `The invitation for ${inv.email} was revoked.` }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function ExpiredBadge() {
  return (
    <span className="rounded-sm border border-amber-300 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-amber-800 dark:border-amber-700 dark:text-amber-300">
      Expired
    </span>
  );
}

function RoleBadge({ role }: { role: "owner" | "practitioner" | "receptionist" }) {
  return (
    <span
      className={`rounded-sm px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${
        role === "owner"
          ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
          : "border border-neutral-300 text-neutral-600 dark:border-neutral-700 dark:text-neutral-400"
      }`}
    >
      {role}
    </span>
  );
}
