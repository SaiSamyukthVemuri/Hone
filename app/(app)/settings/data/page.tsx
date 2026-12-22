import { Card } from "@/components/ui/card";
import { buttonClasses } from "@/components/ui/button";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { MetricTile } from "@/components/ui/metric-tile";
import { PageHeader } from "@/components/ui/page-header";
import { SectionLabel } from "@/components/ui/section-label";
import { StatusPill } from "@/components/ui/status-pill";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import {
  excludedResources,
  exportedResources,
  pendingResources,
} from "@/lib/export/resource-registry";

import { ExportButton } from "./ExportButton";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";

async function loadCounts(studioId: string): Promise<{
  clientCount: number | null;
  sessionCount: number | null;
  entryCount: number | null;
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
      .select("id", { count: "exact", head: true }),
    supabase
      .from("laser_entries")
      .select("id", { count: "exact", head: true }),
  ]);

  return {
    clientCount: clientsRes.count,
    sessionCount: sessionsRes.count,
    entryCount: electRes.count === null || laserRes.count === null ? null : electRes.count + laserRes.count,
  };
}

function fmt(n: number | null): string | null {
  return n === null ? null : n.toLocaleString();
}

const DISCLOSURE = cx("w-fit cursor-pointer select-none py-3.5 text-sm font-medium text-fg pointer-fine:py-1.5", FOCUS_RING);

export default async function DataSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can view and export studio data.</OwnerOnlyNotice>;
  }
  const { clientCount, sessionCount, entryCount } = await loadCounts(studio.id);

  const included = exportedResources();
  const pending = pendingResources();
  const withheld = excludedResources();

  return (
    <div className="flex flex-col gap-4">
      <section className="flex flex-col gap-4">
        <PageHeader title="Your data" headingLevel={2} focusTitle />
        <div className="grid grid-cols-3 gap-3">
          <MetricTile size="compact" label="Clients" value={fmt(clientCount)} unavailable="Could not be counted." />
          <MetricTile size="compact" label="Sessions" value={fmt(sessionCount)} unavailable="Could not be counted." />
          <MetricTile size="compact" label="Entries" value={fmt(entryCount)} unavailable="Could not be counted." />
        </div>
        <p className="max-w-[680px] text-sm leading-relaxed text-fg-muted">
          All client records, session notes, and pricing belong to you. Hone
          uses third-party infrastructure that may process this data outside
          Canada. See the{" "}
          <a href="/privacy" className="underline">
            Privacy Policy
          </a>{" "}
          for current hosting and subprocessors. You can download a copy of the
          studio records listed below at any time, import existing records from
          CSV (coming soon), or delete everything permanently (coming soon).
        </p>
      </section>

      <DataCard
        anchorId="export-data"
        title="Export your data"
        body="Download a copy of the studio records listed below as a ZIP of CSV files. It is a NAMED SUBSET, not everything Hone holds for you: the second list says what it does not yet carry, and the same list travels inside the ZIP so the archive can be read on its own later. Reads are paginated to exhaustion, so no file is silently truncated, and manifest.json records how many rows each file received and whether that number was checked against the database. It is not point-in-time consistent and is not a transactional database backup. It does not replace Hone's disaster-recovery backups."
      >
        <ExportButton />
        <div className="flex flex-col gap-5 border-t border-line pt-4">
          <div>
            <SectionLabel as="p">
              Included · {included.length} files
            </SectionLabel>
            <details className="max-w-[620px]">
              <summary className={DISCLOSURE}>
                See all {included.length} files
              </summary>
            <ul className="mt-2 flex max-w-[600px] list-disc flex-col gap-1 pl-5 text-sm leading-relaxed text-fg-muted">
              {included.map(({ resource, disposition }) => (
                <li key={resource}>
                  <span className="font-medium text-fg">
                    {disposition.file}
                  </span>{" "}
                  {disposition.description}
                </li>
              ))}
              <li>
                <span className="font-medium text-fg">
                  manifest.json
                </span>{" "}
                How many rows went into each file, whether that count was checked
                against the database, and the machine-readable list of what is
                not included.
              </li>
            </ul>
            </details>
          </div>

          <div>
            <SectionLabel as="p">
              Not included yet · {pending.length} record types
            </SectionLabel>
            <p className="mt-1.5 max-w-[620px] text-sm leading-relaxed text-fg-muted">
              These are your records and they are safe in Hone, but this export
              does not carry them yet. Most important:{" "}
              <span className="font-medium text-fg">
                treatment photos, intake forms, signed consents, your service
                menu and payment records
              </span>
              . If you need any of them, email hello@hone.care and we will get
              them to you.
            </p>
            <details className="mt-2 max-w-[620px]">
              <summary className={DISCLOSURE}>
                See all {pending.length}
              </summary>
              <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed text-fg-muted">
                {pending.map(({ resource, disposition }) => (
                  <li key={resource}>
                    <span className="font-medium text-fg">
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
            <p className="mt-1.5 max-w-[620px] text-sm leading-relaxed text-fg-muted">
              Private practitioner notes and warnings are kept out of this
              general export on purpose. So are login credentials, connection
              secrets and Hone&rsquo;s own platform records, which are not your
              studio&rsquo;s content and are never safe to hand over in a file.
            </p>
            <details className="mt-2 max-w-[620px]">
              <summary className={DISCLOSURE}>
                See all {withheld.length}
              </summary>
              <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed text-fg-muted">
                {withheld.map(({ resource, disposition }) => (
                  <li key={resource}>
                    <span className="font-medium text-fg">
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

          <p className="max-w-[620px] text-sm leading-relaxed text-fg-muted">
            <span className="font-medium text-fg">
              Keeping your own copy:
            </span>{" "}
            downloading an export after a real charting day is worth doing, and
            it is a genuine copy of the files listed above. It is not a full
            backup of your studio: it leaves out the record types in the second
            list, and it does not include sessions you have deleted. Hone keeps
            its own disaster-recovery backups separately.
          </p>

        </div>
      </DataCard>

      <DataCard
        anchorId="import-csv"
        title="Import clients from CSV"
        body="Bring existing client records in from a spreadsheet. Import is currently operator-assisted, Hone brings your records over for you."
      >
        <a
          href="/settings/import"
          className={buttonClasses({ className: "self-start" })}
        >
          How importing works
        </a>
      </DataCard>

      <DataCard
        anchorId="delete-data"
        title="Delete all studio data"
        body="Permanently remove every client, session, and entry. This cannot be undone."
      >
        <p><StatusPill>Not available yet</StatusPill></p>
      </DataCard>

      <p className="text-xs text-fg-muted">
        Encrypted at rest. Exportable at any time. Hosting and subprocessors,
        including where data is processed, are listed in the{" "}
        <a href="/privacy" className="underline">
          Privacy Policy
        </a>
        .
      </p>
    </div>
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
      className="flex scroll-mt-24 flex-col gap-3 p-4"
    >
      <h3 className="text-sm font-semibold text-fg">{title}</h3>
      <p className="max-w-[600px] text-sm leading-relaxed text-fg-muted">
        {body}
      </p>
      {children}
    </Card>
  );
}
