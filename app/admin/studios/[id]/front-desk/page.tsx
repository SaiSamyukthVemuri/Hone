import Link from "next/link";
import { notFound } from "next/navigation";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { readFrontDeskHistory, readStudioFrontDesk } from "@/lib/rollouts/studio-front-desk";
import { FrontDeskControl } from "./FrontDeskControl";

// Hone Admin -> Studios -> [Studio] -> Front Desk (0420). A platform admin turns Front Desk on or off for THIS studio and sets its receptionist seat
// limit. Admin-only: the layout redirects non-admins, this page re-checks, and the action re-checks again. It shows the studio's name, numbers and
// the admins' own emails in the change history; no receptionist, client or grant reason is shown here.

export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function StudioFrontDeskPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const studioId = id.toLowerCase();
  const [desk, history] = await Promise.all([readStudioFrontDesk(studioId), readFrontDeskHistory(studioId)]);
  if (desk === "not_found") notFound();

  return (
    <div className="flex max-w-3xl flex-col gap-8">
      <header>
        <Link href={`/admin/studios/${studioId}`} className="text-sm text-neutral-500 hover:text-neutral-900 dark:hover:text-neutral-100">
          ← {desk ? desk.name : "Studio"}
        </Link>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Front Desk</h1>
        <p className="mt-1 max-w-prose text-sm text-neutral-500">
          Front Desk lets this studio&rsquo;s owner invite receptionists in Settings → Team, up to the seat limit set here. Turning it on or off here
          changes this studio only.
        </p>
      </header>

      {desk === null ? (
        <p role="alert" className="rounded border border-red-600 px-3 py-2 text-sm">
          This studio&rsquo;s Front Desk setting could not be read. Nothing is shown as on. Reload to try again.
        </p>
      ) : (
        <>
          <section aria-labelledby="front-desk-now" className="flex flex-col gap-3">
            <h2 id="front-desk-now" className="text-xl font-medium">Now</h2>
            <dl className="grid grid-cols-1 gap-3 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800 sm:grid-cols-2">
              <Row label="Status"><span data-testid="studio-front-desk-status">{desk.listing.switchOn ? "On" : "Off"}</span></Row>
              <Row label="Receptionist seat limit">{desk.listing.seatLimit}</Row>
              <Row label="Active receptionists">{desk.listing.seatsActive}</Row>
              <Row label="Pending receptionist invitations">{desk.listing.seatsReserved}</Row>
              <Row label={desk.listing.seatsOverLimit > 0 ? "Over the limit" : "Seats free"}>
                {desk.listing.seatsOverLimit > 0
                  ? desk.listing.seatsOverLimit
                  : Math.max(0, desk.listing.seatLimit - desk.listing.seatsActive - desk.listing.seatsReserved)}
              </Row>
            </dl>
            {desk.listing.seatsOverLimit > 0 ? (
              <p className="text-sm text-amber-700 dark:text-amber-300">
                {desk.listing.seatsOverLimit === 1 ? "1 receptionist is" : `${desk.listing.seatsOverLimit} receptionists are`} over the seat limit and
                can&rsquo;t use Front Desk until the owner frees a seat or the limit is raised.
              </p>
            ) : null}
            {desk.otherStudiosListedWhileOff > 0 && !desk.listing.switchOn ? (
              <p className="text-sm text-neutral-600 dark:text-neutral-400">
                Front Desk is off for every studio while {desk.otherStudiosListedWhileOff === 1 ? "1 other studio is" : `${desk.otherStudiosListedWhileOff} other studios are`} still
                on its list, so this studio can&rsquo;t be turned on by itself.{" "}
                <Link href="/admin/front-desk" className="underline">Review the list in Admin &gt; Front desk</Link>.
              </p>
            ) : null}
          </section>

          <section aria-labelledby="front-desk-change" className="flex flex-col gap-3">
            <h2 id="front-desk-change" className="text-xl font-medium">Change</h2>
            <FrontDeskControl
              studioId={studioId}
              studioName={desk.name}
              on={desk.listing.switchOn}
              seatLimit={desk.listing.seatLimit}
              seatsActive={desk.listing.seatsActive}
              seatsReserved={desk.listing.seatsReserved}
            />
          </section>
        </>
      )}

      <section aria-labelledby="front-desk-history" className="flex flex-col gap-3">
        <h2 id="front-desk-history" className="text-xl font-medium">Changes</h2>
        {history === null ? (
          <p className="text-sm text-amber-700 dark:text-amber-300">The change history could not be read. Reload to try again.</p>
        ) : history.length === 0 ? (
          <p className="text-sm text-neutral-500">No Front Desk changes are recorded for this studio.</p>
        ) : (
          <>
            <p className="text-sm" data-testid="front-desk-last-changed">
              Last changed by {history[0].actorEmail ?? "an unrecorded admin"} on <FormattedDateTime iso={history[0].at} />.
            </p>
            <ol className="divide-y divide-neutral-200 text-sm dark:divide-neutral-800">
              {history.map((h, i) => (
                <li key={`${h.at}-${i}`} className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-2">
                  <span>{h.summary}</span>
                  <span className="text-neutral-500">
                    {h.actorEmail ?? "Unrecorded admin"} · <FormattedDateTime iso={h.at} />
                  </span>
                </li>
              ))}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-neutral-500">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}
