import { FormattedDateTime } from "@/components/formatted-date-time";
import type { StudioActivity } from "@/lib/admin/studio-activity";
import { STUDIO_ACTIVITY_WINDOW_MS } from "@/lib/admin/studio-activity";
import type { StaffSignInReport, StaffSignInState } from "@/lib/admin/staff-sign-in";

const HOURS = Math.round(STUDIO_ACTIVITY_WINDOW_MS / 3_600_000);

export function StudioActivitySection({ activity }: { activity: StudioActivity }) {
  return (
    <section aria-labelledby="studio-activity-heading">
      <h2 id="studio-activity-heading" className="mb-3 text-xl font-medium">
        Studio activity
      </h2>
      <div className="rounded-lg border border-line p-4 text-sm" data-testid="studio-activity">
        {activity.state === "active" ? (
          <p>
            <span className="rounded bg-success-surface px-2 py-0.5 font-medium text-success-fg">
              Active recently
            </span>{" "}
            <span className="text-fg-muted">
              Last recorded work <FormattedDateTime iso={activity.at} />
            </span>
          </p>
        ) : activity.state === "inactive" ? (
          <p>
            <span className="rounded bg-status-neutral-surface px-2 py-0.5 font-medium text-fg">
              No recent activity
            </span>{" "}
            <span className="text-fg-muted">
              {activity.at ? (
                <>
                  Last recorded work <FormattedDateTime iso={activity.at} />
                </>
              ) : (
                "No recorded work yet"
              )}
            </span>
          </p>
        ) : (
          <p>
            <span className="rounded bg-status-neutral-surface px-2 py-0.5 font-medium text-fg">
              Unknown
            </span>{" "}
            <span className="text-fg-muted">The activity could not be read just now.</span>
          </p>
        )}
        <p className="mt-2 text-xs text-fg-muted">
          Recent means recorded work in the last {HOURS} hours (appointments, sessions, treatment blocks, settlements). Only a time is shown, no
          client or clinical content. This is separate from billing and subscription status.
        </p>
      </div>
    </section>
  );
}

function SignInCell({ s }: { s: StaffSignInState }) {
  switch (s.state) {
    case "signed_in":
      return <FormattedDateTime iso={s.at} />;
    case "never_signed_in":
      return <span className="text-fg-muted">Never signed in</span>;
    case "account_removed":
      return <span className="text-fg-muted">Account removed</span>;
    default:
      return <span className="text-fg-muted">Unknown</span>;
  }
}

const ROLE_LABEL = { owner: "Owner", practitioner: "Practitioner", receptionist: "Receptionist" } as const;

function PendingInvites({ counts }: { counts: StaffSignInReport["pendingInvites"] }) {
  if (counts === null) {
    return <p className="mt-2 text-sm text-fg-muted">Pending invitations: unknown, they could not be read just now.</p>;
  }
  if (counts.total === 0) return null;
  if (counts.truncated) {
    return (
      <p className="mt-2 text-sm text-fg" data-testid="pending-invitations">
        More than {counts.total} invitations pending. Not yet accepted, so no sign-in to show.
      </p>
    );
  }
  const parts = [
    counts.owner ? `${counts.owner} owner` : null,
    counts.practitioner ? `${counts.practitioner} practitioner` : null,
    counts.receptionist ? `${counts.receptionist} receptionist` : null,
  ].filter(Boolean);
  return (
    <p className="mt-2 text-sm text-fg" data-testid="pending-invitations">
      {counts.total} {counts.total === 1 ? "invitation" : "invitations"} pending: {parts.join(", ")}. Not yet accepted, so no sign-in to show.
    </p>
  );
}

export function StaffSignInSection({ report }: { report: StaffSignInReport }) {
  return (
    <section aria-labelledby="staff-sign-in-heading">
      <h2 id="staff-sign-in-heading" className="mb-3 text-xl font-medium">
        Staff last sign-in
      </h2>
      {report.unavailable ? (
        <p className="text-sm text-fg-muted" data-testid="staff-sign-in-unavailable">
          Unknown: the staff list could not be read just now.
        </p>
      ) : report.staff.length === 0 ? (
        <p className="text-sm text-fg-muted" data-testid="staff-none-accepted">
          No accepted staff yet.
        </p>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line text-sm" data-testid="staff-sign-in">
          {report.staff.map((m) => (
            <li key={m.key} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2">
              <span>
                <span className="font-medium">{m.displayName}</span>{" "}
                <span className="text-fg-muted">{ROLE_LABEL[m.role]}</span>
                {m.active ? null : (
                  <span className="ml-2 rounded bg-status-neutral-surface px-1.5 py-0.5 text-xs font-medium text-fg">
                    Revoked
                  </span>
                )}
              </span>
              <span data-testid="staff-sign-in-time">
                <SignInCell s={m.signIn} />
              </span>
            </li>
          ))}
        </ul>
      )}
      {report.unavailable ? null : <PendingInvites counts={report.pendingInvites} />}
      {report.truncated ? (
        <p className="mt-2 text-xs text-fg-muted">Only the first 50 staff are listed.</p>
      ) : null}
      <p className="mt-2 text-xs text-fg-muted">
        Last successful sign-in for the person&rsquo;s account, the same time on every studio they belong to. It is not presence: it does not
        say anyone is online now, and a long-lived session can look stale. Separate from studio activity and from billing status.
      </p>
    </section>
  );
}
