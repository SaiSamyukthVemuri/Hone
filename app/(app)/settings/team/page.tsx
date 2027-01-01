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
import { getOwnerTeamSeats } from "@/lib/subscriptions/owner-team-seats";
import { PLANS } from "@/lib/subscriptions/plans";
import { InviteForm } from "./InviteForm";
import {
  removePractitionerAction,
  revokeInvitationAction,
} from "./actions";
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
import { countUpcomingAppointments, upcomingAppointmentsLabel } from "@/lib/appointments/upcoming-count";
import { readReceptionistInvites } from "@/lib/team-seats/front-desk-rollout";
import { hasLivePendingInvitation } from "@/lib/studios/owner-invite-conflict";
import { getRequiredAppOrigin } from "@/lib/app-origin";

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
): Promise<PendingInvitation[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("pending_invitations")
    .select("*")
    .eq("studio_id", studioId)
    .eq("status", "pending")
    .order("created_at", { ascending: false });
  if (error)
    throw new Error(`Failed to load invitations: ${dbErrorCode(error)}`);
  return (data ?? []) as PendingInvitation[];
}

export default async function TeamSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();

  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can manage the team.</OwnerOnlyNotice>;
  }

  const [practitioners, invitations, seats, receptionists, receptionistInvites] = await Promise.all([
    getPractitionersForStudio(studio.id),
    getPendingInvitations(studio.id),
    getOwnerTeamSeats(studio.id),
    getReceptionists(studio.id),
    readReceptionistInvites(studio.id),
  ]);

  const supabase = await createClient();
  const [showReviewLink, upcoming] = await Promise.all([
    shouldShowReviewLink(studio.id),
    Promise.all(
      practitioners
        .filter((p) => p.role !== "owner" && p.id !== practitioner.id)
        .map(async (p) => [p.id, await countUpcomingAppointments(supabase, studio.id, p.id)] as const),
    ).then((counts) => new Map(counts)),
  ]);

  return (
    <div className="flex flex-col gap-12">
      <p id="team-live" role="status" aria-live="polite" className="sr-only" />
      <CurrentPractitioners
        practitioners={practitioners}
        currentPractitionerId={practitioner.id}
        showReviewLink={showReviewLink}
        upcoming={upcoming}
      />

      <section className="flex flex-col gap-4">
        <div>
          <h2 id="invite-practitioner" className="scroll-mt-24 text-xl font-medium">
            {seats ? <>Invite a team member</> : <>Invite a practitioner</>}
          </h2>
          <p className="mt-1 text-sm text-neutral-500">
            We email your teammate a sign-in link, and give you a message you
            can share too. They sign in with the same email and accept the
            invitation to join your studio.
          </p>
        </div>
        {seats && (
          <div className="space-y-1 text-sm" aria-label="Plan seats">
            <p className="font-medium">{PLANS[seats.plan].label} plan</p>
            <p>Practitioners: {seats.practitioner_used} of {seats.practitioner_limit} seats used</p>
            <p>{seats.receptionist_limit === 0 ? "Receptionists are not included in Solo." :
              `Receptionists: ${seats.receptionist_used} of ${seats.receptionist_limit} seats used`}</p>
            <p className="text-neutral-500">The owner counts as a practitioner. Pending invites reserve seats until accepted, revoked or expired.</p>
          </div>
        )}
        <InviteForm seats={seats} receptionistInvites={receptionistInvites} signInOrigin={getRequiredAppOrigin()} />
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
  upcoming,
}: {
  showReviewLink: boolean;
  upcoming: Map<string, number | null>;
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
          const removable = p.role !== "owner" && !isSelf;
          const upcomingCount = upcoming.get(p.id) ?? null;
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
              {removable && upcomingCount === null && (
                <p data-testid="team-upcoming-unknown" className="text-sm text-neutral-600 dark:text-neutral-400">
                  We couldn&apos;t check for upcoming appointments. Reload this page before removing {p.display_name}.
                </p>
              )}
              {removable && upcomingCount !== null && upcomingCount > 0 && (
                <div className="flex flex-col sm:items-end">
                  <p data-testid="team-upcoming-count" className="text-sm">{upcomingAppointmentsLabel(upcomingCount)}</p>
                  <Link
                    href={`/calendar/check-practitioner?practitioner=${p.id}`}
                    data-testid="team-upcoming-review"
                    aria-label={`Review upcoming appointments for ${p.display_name}`}
                    className="inline-flex min-h-[44px] items-center text-sm font-medium underline underline-offset-2"
                  >
                    Review upcoming appointments
                  </Link>
                  <p className="text-xs text-neutral-500">If you remove {p.display_name} first, these stay booked with them until you reassign or cancel them.</p>
                </div>
              )}
              {removable && upcomingCount !== null && (
                <ConfirmActionForm
                  action={removePractitionerAction}
                  fields={{ id: p.id, confirmed_upcoming: String(upcomingCount) }}
                  triggerLabel="Remove"
                  triggerAriaLabel={`Remove ${p.display_name}`}
                  title={`Remove ${p.display_name} from the team?`}
                  description={upcomingCount > 0
                    ? `${p.display_name} still has ${upcomingAppointmentsLabel(upcomingCount)}. They stay booked with ${p.display_name} until you reassign or cancel them, and clients are not told. ${p.display_name} will lose access to this studio. Their records are kept.`
                    : `${p.display_name} will be deactivated and lose access to this studio. Their existing appointments and records are kept.`}
                  confirmLabel={upcomingCount > 0 ? "Remove anyway" : "Remove"}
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
  invitations: PendingInvitation[];
}) {
  const now = new Date();
  const rows = invitations.map((inv) => ({ inv, expired: !hasLivePendingInvitation([inv], now) }));
  const expiredCount = rows.filter((row) => row.expired).length;
  const waiting = invitations.length - expiredCount;
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 id="pending-invitations" tabIndex={-1} className="scroll-mt-24 text-xl font-medium outline-none">
          Pending invitations
        </h2>
        <p className="mt-1 text-sm text-neutral-500">
          {invitations.length === 0
            ? "Nothing pending."
            : `${waiting} waiting.${expiredCount > 0 ? ` ${expiredCount} expired.` : ""}`}
        </p>
      </div>
      {invitations.length > 0 && (
        <ul className="divide-y divide-neutral-200 overflow-hidden rounded-lg border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
          {rows.map(({ inv, expired }) => (
            <li
              key={inv.id}
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-2">
                  <span className="font-medium">{inv.email}</span>
                  <RoleBadge role={inv.role} />
                </div>
                <div className="text-xs text-neutral-500">
                  {inv.display_name ? (
                    inv.display_name
                  ) : (
                    <em>no name set</em>
                  )}
                  {" · invited "}
                  {relativeTime(inv.created_at)}
                </div>
                {expired && (
                  <div className="text-xs text-amber-700 dark:text-amber-300">
                    Expired. Invite them again to send a new one.
                  </div>
                )}
              </div>
              <ConfirmActionForm
                action={revokeInvitationAction}
                fields={{ id: inv.id }}
                triggerLabel={expired ? "Remove" : "Revoke"}
                triggerAriaLabel={`${expired ? "Remove" : "Revoke"} the invitation for ${inv.email}`}
                title={expired ? "Remove this expired invitation?" : "Revoke this invitation?"}
                description={expired
                  ? `The invitation for ${inv.email} has expired and no longer works. You can invite them again later.`
                  : `The invitation for ${inv.email} will stop working, so they can no longer join the studio with it. You can invite them again later.`}
                confirmLabel={expired ? "Remove invitation" : "Revoke invitation"}
                busyLabel={expired ? "Removing…" : "Revoking…"}
                afterSuccess={{ focusId: "pending-invitations", announceId: "team-live", message: `The invitation for ${inv.email} was ${expired ? "removed" : "revoked"}.` }}
              />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function RoleBadge({ role }: { role: PendingInvitation["role"] }) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
        role === "owner"
          ? "bg-neutral-900 text-white dark:bg-white dark:text-neutral-900"
          : "border border-neutral-300 text-neutral-600 dark:border-neutral-700 dark:text-neutral-400"
      }`}
    >
      {role.charAt(0).toUpperCase() + role.slice(1)}
    </span>
  );
}
