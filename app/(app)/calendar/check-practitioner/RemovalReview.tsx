import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { clientDisplayName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { upcomingForRemoval, type OpenAppointment } from "@/lib/appointments/check-practitioner";
import { ReassignRow } from "./ReassignRow";

const LIMIT = 500;

type Person = { id: string; name: string; active: boolean };
type Option = { id: string; displayName: string };
type Row = {
  id: string;
  starts_at: string;
  practitioner_id: string | null;
  created_by_practitioner_id: string | null;
  client: { name: string | null; preferred_name?: string | null } | { name: string | null; preferred_name?: string | null }[] | null;
  service: { name: string | null } | { name: string | null }[] | null;
  sessions: { performed_by_practitioner_id: string | null; started_at: string | null; deleted_at: string | null }[] | null;
};

const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? (v[0] ?? null) : v);

export async function renderRemovalReview({ studioId, person, options }: { studioId: string; person: Person; options: Option[] }) {
  const supabase = await createClient();
  const now = new Date();
  const res = await readWithPreferredName((withPreferred) =>
    supabase
      .from("appointments")
      .select(
        `id, starts_at, practitioner_id, created_by_practitioner_id, client:clients(${preferredNameColumn(withPreferred)}name), service:services(name), sessions(performed_by_practitioner_id, started_at, deleted_at)`,
      )
      .eq("studio_id", studioId)
      .eq("practitioner_id", person.id)
      .eq("status", "confirmed")
      .gt("starts_at", now.toISOString())
      .order("starts_at")
      .order("id")
      .range(0, LIMIT - 1),
  );
  if (res.error) {
    return (
      <p role="alert" className="text-sm text-neutral-600">
        We couldn&apos;t load this list. Please try again.
      </p>
    );
  }
  const rows = (res.data ?? []) as unknown as Row[];
  const open: OpenAppointment[] = rows.map((r) => {
    const live = (r.sessions ?? []).filter((s) => s.deleted_at === null || s.deleted_at === undefined);
    const starts = live.map((s) => s.started_at).filter((x): x is string => !!x).sort();
    return {
      id: r.id,
      startsAt: r.starts_at,
      practitionerId: r.practitioner_id,
      createdByPractitionerId: r.created_by_practitioner_id,
      performedBy: [],
      linkedSessionCount: live.length,
      treatmentStartedAt: starts[0] ?? null,
    };
  });
  const items = upcomingForRemoval(open, person.id, now);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const others = options.filter((o) => o.id !== person.id);

  return (
    <section className="mx-auto flex max-w-3xl flex-col gap-5" data-testid="removal-review">
      <header className="flex flex-col gap-1">
        <Link href="/settings/team#practitioners" className="inline-flex min-h-[44px] items-center text-sm underline underline-offset-2">
          Back to the team
        </Link>
        <h1 className="text-xl font-semibold">Upcoming appointments for {person.name}</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          {person.active
            ? `Reassign or cancel each one before removing ${person.name}. Nothing changes until you change it here.`
            : `${person.name} is no longer on the team. Reassign or cancel each one. Nothing changes until you change it here.`}
        </p>
        {items.length > 0 && (
          <p data-testid="removal-review-summary" className="text-sm font-medium">
            {`${items.length}${rows.length === LIMIT ? "+" : ""} upcoming appointment${items.length === 1 ? "" : "s"}`}
          </p>
        )}
      </header>
      {items.length === 0 ? (
        <div data-testid="removal-review-empty" className="flex flex-col gap-1 text-sm">
          <p>
            {person.name} has no upcoming appointments.
            {person.active ? " You can remove them from the team now." : ""}
          </p>
          <Link href="/settings/team#practitioners" className="inline-flex min-h-[44px] items-center font-medium underline underline-offset-2">
            Go to the team
          </Link>
        </div>
      ) : (
        <>
          {others.length === 0 && (
            <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">
              No other practitioner can take these. Cancel them from the appointment, or invite a practitioner first.
            </p>
          )}
          <ul className="flex flex-col gap-3">
            {items.map((it) => {
              const r = byId.get(it.id)!;
              const client = one(r.client);
              const service = one(r.service);
              return (
                <li
                  key={it.id}
                  data-testid="removal-review-item"
                  data-phase={it.phase}
                  className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-3 dark:border-neutral-800"
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <span className="font-medium">
                      {client ? clientDisplayName({ name: client.name ?? "", preferred_name: client.preferred_name ?? null }) : "Client"}
                      {service?.name ? ` · ${service.name}` : ""}
                    </span>
                    <FormattedDateTime iso={it.startsAt} />
                  </div>
                  {it.phase === "upcoming" ? (
                    others.length > 0 && <ReassignRow appointmentId={it.id} options={others} suggestionId={null} currentId={person.id} />
                  ) : (
                    <p className="text-xs text-neutral-600 dark:text-neutral-400">
                      Treatment is already recorded, so the practitioner is not changed here. Open the appointment to cancel or complete it.
                    </p>
                  )}
                  <div>
                    <Link
                      href={`/calendar/${it.id}`}
                      data-testid="removal-review-open"
                      className="inline-flex min-h-[44px] items-center text-sm font-medium underline underline-offset-2"
                    >
                      Open appointment
                    </Link>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
