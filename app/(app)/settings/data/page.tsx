import Link from "next/link";
import { Card } from "@/components/ui/card";
import { buttonClasses } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { SectionLabel } from "@/components/ui/section-label";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { exportedResources } from "@/lib/export/resource-registry";
import { readResourceInventory, type ResourceInventory } from "@/lib/export/resource-inventory";

import { ExportButton } from "./ExportButton";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";

async function loadCounts(studioId: string): Promise<{
  clientCount: number;
  sessionCount: number;
  entryCount: number;
}> {
  const supabase = await createClient();
  const [clientsRes, sessionsRes, electRes, laserRes] = await Promise.all([
    supabase
      .from("clients")
      .select("id", { count: "exact", head: true })
      .eq("studio_id", studioId),
    supabase
      .from("sessions")
      .select("id", { count: "exact", head: true })
      .eq("studio_id", studioId),
    supabase
      .from("electrolysis_entries")
      .select("id, sessions!inner(id)", { count: "exact", head: true })
      .eq("sessions.studio_id", studioId)
      .limit(1),
    supabase
      .from("laser_entries")
      .select("id, sessions!inner(id)", { count: "exact", head: true })
      .eq("sessions.studio_id", studioId)
      .limit(1),
  ]);

  function exactCount({ count, error }: { count: number | null; error: unknown }) {
    if (error || count === null || !Number.isSafeInteger(count) || count < 0) {
      throw new Error("Failed to load studio counts");
    }
    return count;
  }

  return {
    clientCount: exactCount(clientsRes),
    sessionCount: exactCount(sessionsRes),
    entryCount: exactCount(electRes) + exactCount(laserRes),
  };
}

function fmt(n: number): string {
  return n.toLocaleString();
}

export default async function DataSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can view and export studio data.</OwnerOnlyNotice>;
  }
  const [counts, inventory] = await Promise.all([
    loadCounts(studio.id).catch(() => null),
    createClient().then(readResourceInventory).catch(() => null),
  ]);

  const included = exportedResources();

  return (
    <div className="flex flex-col gap-10">
      <section className="flex flex-col gap-5">
        <PageHeader title="Your data" headingLevel={2} focusTitle />
        {counts ? (
          <p className="max-w-[640px] text-base leading-relaxed text-neutral-700 dark:text-neutral-300 md:text-lg">
            {studio.name} has {fmt(counts.clientCount)}{" "}
            {counts.clientCount === 1 ? "client" : "clients"}, {fmt(counts.sessionCount)}{" "}
            {counts.sessionCount === 1 ? "session" : "sessions"}, and {fmt(counts.entryCount)}{" "}
            {counts.entryCount === 1 ? "entry" : "entries"} in Hone.
          </p>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <p role="alert">We couldn’t load the record counts for {studio.name}.</p>
            <a href="/settings/data" className={buttonClasses({ size: "sm" })}>Retry counts</a>
          </div>
        )}
        <p className="max-w-[680px] text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
          All client records, session notes, and pricing belong to you. Hone
          uses third-party infrastructure that may process this data outside
          Canada. See the{" "}
          <Link href="/privacy" className="underline">
            Privacy Policy
          </Link>{" "}
          for current hosting and subprocessors. You can download a copy of the
          studio records listed below at any time, import existing records from
          CSV (coming soon), or ask us in writing to delete data.
        </p>
      </section>

      <DataCard
        anchorId="export-data"
        title="Export your data"
        body="Download a copy of the studio records listed below as a ZIP of CSV files. It is a NAMED SUBSET, not everything Hone holds for you: the second list says what it does not yet carry, and the same list travels inside the ZIP so the archive can be read on its own later. Reads are paginated to exhaustion, so no file is silently truncated, and manifest.json records how many rows each file received and whether that number was checked against the database. It is not point-in-time consistent and is not a transactional database backup. It does not replace Hone's disaster-recovery backups."
      >
        <div className="flex flex-col gap-5">
          <div>
            <SectionLabel as="p">
              Included · {included.length} files
            </SectionLabel>
            <ul className="mt-1.5 flex max-w-[600px] list-disc flex-col gap-1 pl-5 text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
              {included.map(({ resource, disposition }) => (
                <li key={resource}>
                  <span className="font-medium text-neutral-800 dark:text-neutral-200">
                    {disposition.file}
                  </span>{" "}
                  {disposition.description}
                </li>
              ))}
              <li>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  manifest.json
                </span>{" "}
                How many rows went into each file, whether that count was checked
                against the database, and the machine-readable list of what is
                not included.
              </li>
            </ul>
          </div>

          {inventory ? <NotIncluded pending={inventory.pending} withheld={inventory.excluded} /> : (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert">We couldn’t load the list of records this export leaves out.</p>
              <a href="/settings/data" className={buttonClasses({ size: "sm" })}>Retry list</a>
            </div>
          )}

          <p className="max-w-[620px] text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
            <span className="font-medium text-neutral-800 dark:text-neutral-200">
              Keeping your own copy:
            </span>{" "}
            downloading an export after a real charting day is worth doing, and
            it is a genuine copy of the files listed above. It is not a full
            backup of your studio: it leaves out the record types in the second
            list, and it does not include sessions you have deleted. Hone keeps
            its own disaster-recovery backups separately.
          </p>

          <ExportButton />
        </div>
      </DataCard>

      <DataCard
        anchorId="import-csv"
        title="Import clients from CSV"
        body="Bring existing client records in from a spreadsheet. Import is currently operator-assisted, Hone brings your records over for you."
      >
        <a
          href="/settings/import"
          className="inline-block rounded-md border border-neutral-300 px-3 py-2 text-sm font-medium hover:bg-neutral-50 dark:border-neutral-700 dark:hover:bg-neutral-900"
        >
          How importing works
        </a>
      </DataCard>

      <DataCard
        anchorId="delete-data"
        title="Delete all studio data"
        body="Permanent deletion is done by hand after a request. We review the request and tell you what can be deleted and what has to be kept, because some records may have to be kept by law. A right to deletion that the law gives you applies."
      >
        <p className="text-sm">
          Ask us at <a href="mailto:privacy@hone.care" className="underline">privacy@hone.care</a>.
        </p>
      </DataCard>

      <p className="text-xs text-neutral-500">
        Encrypted at rest. Exportable at any time. Hosting and subprocessors,
        including where data is processed, are listed in the{" "}
        <Link href="/privacy" className="underline">
          Privacy Policy
        </Link>
        .
      </p>
    </div>
  );
}

function NotIncluded({ pending, withheld }: { pending: ResourceInventory["pending"]; withheld: ResourceInventory["excluded"] }) {
  return (
    <>
      <div>
        <SectionLabel as="p">
          Not included yet · {pending.length} record types
        </SectionLabel>
        <p className="mt-1.5 max-w-[620px] text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
          These are your records and they are safe in Hone, but this export
          does not carry them yet. Most important:{" "}
          <span className="font-medium text-neutral-800 dark:text-neutral-200">
            treatment photos, some chart details of each treated area, your
            waitlist, client messages and payment records
          </span>
          . If you need any of them, email hello@hone.care and we will get
          them to you.
        </p>
        <details className="mt-2 max-w-[620px]">
          <summary className="cursor-pointer text-sm text-neutral-700 underline dark:text-neutral-300">
            See all {pending.length}
          </summary>
          <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
            {pending.map(({ resource, disposition }) => (
              <li key={resource}>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {resource}
                </span>{" "}
                {disposition.reason}
              </li>
            ))}
          </ul>
        </details>
      </div>

      <div>
        <SectionLabel as="p">
          Deliberately withheld · {withheld.length}
        </SectionLabel>
        <p className="mt-1.5 max-w-[620px] text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
          Private practitioner notes and warnings are kept out of this
          general export on purpose. So are login credentials, connection
          secrets and Hone&rsquo;s own platform records, which are not your
          studio&rsquo;s content and are never safe to hand over in a file.
        </p>
        <details className="mt-2 max-w-[620px]">
          <summary className="cursor-pointer text-sm text-neutral-700 underline dark:text-neutral-300">
            See all {withheld.length}
          </summary>
          <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
            {withheld.map(({ resource, disposition }) => (
              <li key={resource}>
                <span className="font-medium text-neutral-800 dark:text-neutral-200">
                  {resource}
                </span>{" "}
                <span className="uppercase tracking-wide text-[0.7rem] text-neutral-500">
                  {disposition.category.replace(/_/g, " ")}
                </span>{" "}
                {disposition.reason}
              </li>
            ))}
          </ul>
        </details>
      </div>
    </>
  );
}

function DataCard({
  anchorId,
  title,
  body,
  children,
}: {
  anchorId: string;
  title: string;
  body: string;
  children: React.ReactNode;
}) {
  return (
    <Card
      as="section"
      id={anchorId}
      padded={false}
      className="flex scroll-mt-24 flex-col gap-4 p-8"
    >
      <h3 className="text-lg font-medium text-fg">{title}</h3>
      <p className="max-w-[600px] text-sm leading-relaxed text-neutral-600 dark:text-neutral-400">
        {body}
      </p>
      {children}
    </Card>
  );
}
