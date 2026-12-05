import { FormattedDateTime } from "@/components/formatted-date-time";
import type { StudioSuspensionView } from "@/lib/admin/studio-suspension";
import { SuspensionControl } from "./SuspensionControl";

// HON-83. The studio's lifecycle state on the admin studio detail page: Active or Suspended,
// since when, and the latest suspend/restore records (who, when, why). The control is shown
// only when the state was read; an unreadable state never offers an action.

export function StudioSuspensionSection({
  studioId,
  studioName,
  view,
}: {
  studioId: string;
  studioName: string;
  view: StudioSuspensionView;
}) {
  return (
    <section
      aria-labelledby="studio-state-heading"
      data-testid="studio-state"
      className="flex flex-col gap-4 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="studio-state-heading" className="text-xl font-medium">
          Studio state
        </h2>
        {view.kind === "ready" && (
          <span
            data-testid="studio-state-badge"
            className={
              view.suspended
                ? "rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800 dark:bg-red-950 dark:text-red-200"
                : "rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
            }
          >
            {view.suspended ? "Suspended" : "Active"}
          </span>
        )}
      </div>

      {view.kind === "unavailable" && (
        <p className="text-neutral-500">
          Suspension is not available on this database yet (migration 0412 is not applied). The studio is active.
        </p>
      )}
      {view.kind === "error" && (
        <p className="text-neutral-500">The studio state could not be read. Reload the page to try again.</p>
      )}

      {view.kind === "ready" && (
        <>
          {view.suspended && view.suspendedAt && (
            <p>
              Suspended since <FormattedDateTime iso={view.suspendedAt} />.
            </p>
          )}
          <SuspensionControl studioId={studioId} studioName={studioName} suspended={view.suspended} />
          {view.events.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-medium">History</h3>
              <ul className="flex flex-col gap-2" data-testid="studio-state-history">
                {view.events.map((e, i) => (
                  <li key={`${e.createdAt}-${i}`} className="flex flex-col gap-0.5">
                    <span>
                      <span className="font-medium">{e.action === "suspended" ? "Suspended" : "Restored"}</span>
                      {" · "}
                      <FormattedDateTime iso={e.createdAt} />
                      {" · "}
                      {e.actorEmail}
                    </span>
                    <span className="break-words text-neutral-600 dark:text-neutral-400">{e.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}
