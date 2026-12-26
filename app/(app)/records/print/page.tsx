import Link from "next/link";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import {
  EMPTY_AUDIT_HISTORY,
  getAuditEventsByRecord,
  getClientProcedureRecords,
  getDisinfectantRecords,
  getExposureIncidentRecords,
  getProcedureAuditEvents,
  getSterileItemRecords,
  normalizeProcedureRecordFilter,
  utcInstantsForLocalDayRange,
  UNFILTERED_PROCEDURE_RECORD_LIMIT,
} from "@/lib/record-keeping/queries";
import {
  disinfectantDueStatus,
  disinfectantStatusLabel,
  isDisinfectantAlert,
} from "@/lib/record-keeping/disinfectant-status";
import {
  isSupplyDiscarded,
  supplyExpiryPrintMarker,
} from "@/lib/record-keeping/expiry";
import { todayInTz } from "@/lib/booking/tz";
import type { Client, RecordKeepingAuditEvent } from "@/lib/types/database";
import { PrintButton } from "./print-button";
import { createClient } from "@/lib/supabase/server";
import { clinicalPacketName } from "@/lib/clients/identity";
import { readPrintIdentities } from "@/lib/clients/print-identity";
import { recoverRecordsRead } from "@/lib/record-keeping/section-recovery";
import { RefreshRetryButton } from "../refresh-retry-button";
import {
  linkedPhotoLine,
  loadLinkedPhotoCounts,
} from "@/lib/images/linked-photo-counts";
import { loadCareProvidedLabels } from "@/lib/sessions/care-provided-history";

const SECTION_TITLES = {
  sterile: "Sterile Items Records",
  disinfectants: "Disinfectant Records",
  incidents: "Accidental Blood/Body Fluid Exposure Records",
  procedures: "Client Records for Invasive Procedures",
} as const;
type SectionKey = keyof typeof SECTION_TITLES;

function isSection(v: string | undefined): v is SectionKey {
  return (
    v === "sterile" ||
    v === "disinfectants" ||
    v === "incidents" ||
    v === "procedures"
  );
}

function notRecorded(v: string | null | undefined): string {
  const t = v?.trim();
  return t && t.length > 0 ? t : "Not recorded";
}

function dateOnly(d: string | null): string {
  return d ? d.slice(0, 10) : "Not recorded";
}

function utcStamp(d: Date): string {
  return d.toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

const AUDIT_ACTION_LABELS: Record<RecordKeepingAuditEvent["action"], string> = {
  created: "Created",
  updated: "Updated",
  aftercare_marked: "Marked: risks explained and aftercare provided",
  aftercare_cleared: "Cleared: risks/aftercare mark removed",
  probe_lot_updated: "Probe lot number updated",
};

function HistoryLines({
  events,
  unavailable = false,
}: {
  events: RecordKeepingAuditEvent[] | undefined;
  unavailable?: boolean;
}) {
  if (unavailable) {
    return (
      <div className="mt-1 border-t border-neutral-200 pt-1 text-[11px] text-neutral-600">
        <p className="font-medium">History</p>
        <p>History could not be loaded for this record.</p>
      </div>
    );
  }
  if (!events || events.length === 0) return null;
  return (
    <div className="mt-1 border-t border-neutral-200 pt-1 text-[11px] text-neutral-600">
      <p className="font-medium">History</p>
      <ul className="flex flex-col gap-0.5">
        {events.map((e) => (
          <li key={e.id}>
            {utcStamp(new Date(e.created_at))} · {e.actor_display_name ?? "Unknown"} ·{" "}
            {AUDIT_ACTION_LABELS[e.action] ?? e.action}
            {e.action === "updated" && e.changed_fields.length > 0
              ? ` (${e.changed_fields.join(", ")})`
              : ""}
          </li>
        ))}
      </ul>
    </div>
  );
}

function FieldLine({ label, value }: { label: string; value: string }) {
  return (
    <p>
      <span className="font-medium">{label}:</span> {value}
    </p>
  );
}

export default async function RecordKeepingPrintPage({
  searchParams,
}: {
  searchParams: Promise<{
    section?: string;
    history?: string;
    clientId?: string;
    from?: string;
    to?: string;
  }>;
}) {
  const sp = await searchParams;
  const section: SectionKey = isSection(sp.section) ? sp.section : "sterile";
  const includeHistory = sp.history === "1";
  const { practitioner, studio } = await requirePractitionerWithStudio();
  const isOwner = practitioner.role === "owner";
  const generatedAt = utcStamp(new Date());
  const procedureFilter = normalizeProcedureRecordFilter({
    clientId: sp.clientId,
    from: sp.from,
    to: sp.to,
  });
  const procedureFilterQuery = [
    procedureFilter.clientId ? `&clientId=${procedureFilter.clientId}` : "",
    procedureFilter.from ? `&from=${procedureFilter.from}` : "",
    procedureFilter.to ? `&to=${procedureFilter.to}` : "",
  ].join("");
  const loaded = await recoverRecordsRead("records_print", section, async () => {
    let filteredClient: Pick<Client, "id" | "name"> | null = null;
    if (section === "procedures" && procedureFilter.clientId) {
      const supabase = await createClient();
      const { data, error } = await supabase
        .from("clients")
        .select("id, name")
        .eq("studio_id", studio.id)
        .eq("id", procedureFilter.clientId)
        .is("archived_at", null)
        .maybeSingle();
      if (error) throw new Error("Failed to load client for procedure printout");
      if (data?.id === procedureFilter.clientId) filteredClient = data;
    }
    let body: React.ReactNode;
    switch (section) {
      case "sterile":
        body = await SterilePrint({
          studioId: studio.id,
          includeHistory,
          timezone: studio.timezone,
        });
        break;
      case "disinfectants":
        body = await DisinfectantsPrint({
          studioId: studio.id,
          includeHistory,
          timezone: studio.timezone,
        });
        break;
      case "incidents":
        body = isOwner ? (
          await IncidentsPrint({ studioId: studio.id, includeHistory })
        ) : (
          <p className="text-sm">
            Exposure incident history is owner-only and is not included in
            this export.
          </p>
        );
        break;
      case "procedures":
        body = await ProceduresPrint({
          studioId: studio.id,
          includeHistory,
          timezone: studio.timezone,
          filter: procedureFilter,
        });
        break;
    }
    return { filteredClient, body };
  });

  if (!loaded.ok) {
    return (
      <div
        role="alert"
        data-testid="records-print-unavailable"
        className="flex flex-col gap-3 bg-white text-neutral-900"
      >
        <Link
          href={`/records?section=${section}${section === "procedures" ? procedureFilterQuery : ""}`}
          className="text-sm text-neutral-500 hover:text-neutral-900 print:hidden"
        >
          ← Record Keeping
        </Link>
        <p className="text-lg font-medium">
          Could not load {SECTION_TITLES[section]}. No log was generated.
        </p>
        <p className="text-sm">
          This page is not a record. Nothing is listed because the read failed,
          not because there are no records.
        </p>
        <RefreshRetryButton className="self-start text-sm font-medium underline print:hidden" />
      </div>
    );
  }
  const { filteredClient, body } = loaded.value;

  const showScope = section === "procedures";
  const clientScope = procedureFilter.clientId
    ? filteredClient?.name ?? "(not found in this studio)"
    : "All clients";
  const dateScope = procedureFilter.from || procedureFilter.to
    ? `recorded sessions from ${procedureFilter.from ?? "the first record"} to ${procedureFilter.to ?? "today"}`
    : null;
  const historyAvailable = section !== "incidents" || isOwner;

  return (
    <div className="flex min-w-0 flex-col gap-5 text-neutral-900 dark:text-neutral-100 print:block print:text-black">
      <Link
        href={`/records?section=${section}${section === "procedures" ? procedureFilterQuery : ""}`}
        className="w-fit text-sm font-medium underline underline-offset-4 print:hidden"
      >
        ← Record Keeping
      </Link>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_15rem] print:block">
        <aside className="flex min-w-0 flex-col items-start gap-3 rounded-lg border border-neutral-200 p-4 lg:col-start-2 lg:row-start-1 dark:border-neutral-700 print:hidden">
          <h2 className="font-semibold">Export scope</h2>
          <p className="text-sm">
            {SECTION_TITLES[section]}
            {showScope && <span className="mt-1 block">{clientScope}</span>}
            {showScope && dateScope && <span className="block capitalize">{dateScope}</span>}
          </p>
          {historyAvailable && (
            <Link
              href={`/records/print?section=${section}${includeHistory ? "" : "&history=1"}${section === "procedures" ? procedureFilterQuery : ""}`}
              className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
            >
              {includeHistory ? "Hide history" : "Include history"}
            </Link>
          )}
          <PrintButton />
        </aside>
        <article className="min-w-0 rounded-lg border border-neutral-200 bg-white p-5 text-neutral-900 sm:p-8 lg:col-start-1 lg:row-start-1 print:rounded-none print:border-0 print:p-0">
          <header className="mb-4 border-b border-neutral-300 pb-4">
            <p className="mb-4 text-xs font-medium text-neutral-500 print:hidden">Print preview</p>
            <h1 className="text-2xl font-semibold">{SECTION_TITLES[section]}</h1>
            <p className="mt-1 text-sm">
              {studio.name} · Generated {generatedAt}
              {historyAvailable && includeHistory ? " · Includes edit history" : ""}
            </p>
            {showScope && (procedureFilter.clientId || dateScope) && (
              <p className="mt-1 text-sm font-medium">
                {procedureFilter.clientId ? "Filtered: client " : ""}{clientScope}
                {dateScope && ` · ${dateScope}`}
              </p>
            )}
            <p className="mt-2 text-xs text-neutral-600">
              Generated from studio records. Missing information is shown as Not recorded.
            </p>
          </header>
          {body}
        </article>
      </div>
    </div>
  );
}

async function SterilePrint({
  studioId,
  includeHistory,
  timezone,
}: {
  studioId: string;
  includeHistory: boolean;
  timezone: string;
}) {
  const records = await getSterileItemRecords(studioId);
  const today = todayInTz(timezone);
  const audit = includeHistory
    ? await getAuditEventsByRecord(
        studioId,
        "sterile_item",
        records.map((r) => r.id),
      )
    : EMPTY_AUDIT_HISTORY;
  if (records.length === 0)
    return <p className="text-sm">No sterile item records.</p>;
  return (
    <ul className="flex flex-col divide-y divide-neutral-300 text-sm">
      {records.map((r) => (
        <li key={r.id} className="break-inside-avoid py-2">
          <FieldLine label="Date purchased" value={dateOnly(r.date_purchased)} />
          <FieldLine label="Item description" value={notRecorded(r.item_description)} />
          <FieldLine label="Manufacturer" value={notRecorded(r.manufacturer_name)} />
          <FieldLine label="Amount purchased" value={notRecorded(r.amount_purchased)} />
          <FieldLine label="Lot #" value={notRecorded(r.lot_number)} />

          <FieldLine
            label="Expiry date"
            value={
              r.expiry_date && !isSupplyDiscarded(r.date_discarded) && r.used_up_on == null
                ? `${dateOnly(r.expiry_date)}${supplyExpiryPrintMarker(r.expiry_date, today)}`
                : dateOnly(r.expiry_date)
            }
          />
          {isSupplyDiscarded(r.date_discarded) && (
            <FieldLine
              label="Date discarded"
              value={dateOnly(r.date_discarded)}
            />
          )}
          {r.used_up_on != null && (
            <FieldLine label="Date used up" value={dateOnly(r.used_up_on)} />
          )}
          {r.notes && <FieldLine label="Notes" value={r.notes} />}
          <p className="text-[11px] text-neutral-500">
            Recorded {utcStamp(new Date(r.created_at))}
            {r.updated_at !== r.created_at &&
              ` · Last updated ${utcStamp(new Date(r.updated_at))}`}
          </p>
          <HistoryLines
            events={audit.byRecord.get(r.id)}
            unavailable={audit.unavailableRecordIds.has(r.id)}
          />
        </li>
      ))}
    </ul>
  );
}

async function DisinfectantsPrint({
  studioId,
  includeHistory,
  timezone,
}: {
  studioId: string;
  includeHistory: boolean;
  timezone: string;
}) {
  const records = await getDisinfectantRecords(studioId);
  const audit = includeHistory
    ? await getAuditEventsByRecord(
        studioId,
        "disinfectant",
        records.map((r) => r.id),
      )
    : EMPTY_AUDIT_HISTORY;
  if (records.length === 0)
    return <p className="text-sm">No disinfectant records.</p>;
  const today = todayInTz(timezone);
  return (
    <ul className="flex flex-col divide-y divide-neutral-300 text-sm">
      {records.map((r) => {
        const status = disinfectantDueStatus(r, today);
        const statusLabel = isDisinfectantAlert(status)
          ? disinfectantStatusLabel(status)
          : null;
        return (
          <li key={r.id} className="break-inside-avoid py-2">
            <FieldLine label="Date prepared" value={dateOnly(r.date_prepared)} />
            <FieldLine label="Disinfectant" value={notRecorded(r.disinfectant_name)} />
            <FieldLine label="Concentration" value={notRecorded(r.concentration)} />
            <FieldLine
              label="Date discarded"
              value={r.date_discarded ? dateOnly(r.date_discarded) : "In use"}
            />
            <FieldLine
              label="Replace by"
              value={r.discard_due_date ? dateOnly(r.discard_due_date) : "Not set"}
            />
            {statusLabel && (
              <FieldLine label="Replace status" value={statusLabel} />
            )}
            <FieldLine label="Operator" value={notRecorded(r.operator_name)} />
            {r.notes && <FieldLine label="Notes" value={r.notes} />}
            <p className="text-[11px] text-neutral-500">
              Recorded {utcStamp(new Date(r.created_at))}
              {r.updated_at !== r.created_at &&
                ` · Last updated ${utcStamp(new Date(r.updated_at))}`}
            </p>
            <HistoryLines
            events={audit.byRecord.get(r.id)}
            unavailable={audit.unavailableRecordIds.has(r.id)}
          />
          </li>
        );
      })}
    </ul>
  );
}

async function IncidentsPrint({
  studioId,
  includeHistory,
}: {
  studioId: string;
  includeHistory: boolean;
}) {
  const records = await getExposureIncidentRecords(studioId);
  const audit = includeHistory
    ? await getAuditEventsByRecord(
        studioId,
        "exposure_incident",
        records.map((r) => r.id),
      )
    : EMPTY_AUDIT_HISTORY;
  if (records.length === 0)
    return <p className="text-sm">No exposure incidents recorded.</p>;
  return (
    <ul className="flex flex-col divide-y divide-neutral-300 text-sm">
      {records.map((r) => (
        <li key={r.id} className="break-inside-avoid py-2">
          <FieldLine label="Incident date" value={dateOnly(r.incident_date)} />
          <FieldLine
            label="Exposed person"
            value={notRecorded(r.exposed_person_full_name)}
          />
          <FieldLine
            label="Address"
            value={notRecorded(r.exposed_person_address)}
          />
          <FieldLine label="Phone" value={notRecorded(r.exposed_person_phone)} />
          <FieldLine
            label="How the exposure occurred"
            value={notRecorded(r.exposure_details)}
          />
          <FieldLine label="Action taken" value={notRecorded(r.action_taken)} />
          <FieldLine
            label="Staff involved"
            value={notRecorded(r.staff_involved_name)}
          />
          {r.notes && <FieldLine label="Notes" value={r.notes} />}
          <p className="text-[11px] text-neutral-500">
            Recorded {utcStamp(new Date(r.created_at))}
            {r.updated_at !== r.created_at &&
              ` · Last updated ${utcStamp(new Date(r.updated_at))}`}
          </p>
          <HistoryLines
            events={audit.byRecord.get(r.id)}
            unavailable={audit.unavailableRecordIds.has(r.id)}
          />
        </li>
      ))}
    </ul>
  );
}

async function ProceduresPrint({
  studioId,
  includeHistory,
  timezone,
  filter,
}: {
  studioId: string;
  includeHistory: boolean;
  timezone: string;
  filter: { clientId: string | null; from: string | null; to: string | null };
}) {
  const { fromUtc, toUtcExclusive } = utcInstantsForLocalDayRange(
    filter.from,
    filter.to,
    timezone,
  );
  const records = await getClientProcedureRecords(studioId, {
    clientId: filter.clientId,
    fromUtc,
    toUtcExclusive,
  });
  const audit = includeHistory
    ? await getProcedureAuditEvents(
        studioId,
        records.map((r) => r.sessionId),
      )
    : EMPTY_AUDIT_HISTORY;
  const identities = await readPrintIdentities(await createClient(), records.map((r) => r.clientId));
  const printedName = (r: { clientId: string; clientName: string }) => {
    const id = identities.byClient.get(r.clientId);
    return clinicalPacketName({ name: r.clientName, preferred_name: id?.preferred_name, legal_name: id?.legal_name });
  };
  const careProvided = await loadCareProvidedLabels(
    studioId,
    records.map((r) => r.sessionId),
  ).catch(() => null);
  const photoCounts = filter.clientId
    ? await loadLinkedPhotoCounts(
        studioId,
        filter.clientId,
        records.map((r) => r.sessionId),
      )
    : null;
  if (records.length === 0)
    return (
      <p className="text-sm">
        {filter.clientId || filter.from || filter.to
          ? "No recorded sessions match this filter."
          : "No sessions recorded."}
      </p>
    );
  const cappedUnfiltered =
    !filter.clientId && records.length >= UNFILTERED_PROCEDURE_RECORD_LIMIT;
  return (
    <>
      {!identities.ok && (
        <p className="mb-2 text-xs text-neutral-600">
          Legal names could not be loaded; this printout shows the names on file.
        </p>
      )}
      {cappedUnfiltered && (
        <p className="mb-2 text-sm font-medium text-neutral-700">
          Showing the most recent {UNFILTERED_PROCEDURE_RECORD_LIMIT} records.
          Filter by client for a complete procedure log.
        </p>
      )}
    <ul className="flex flex-col divide-y divide-neutral-300 text-sm">
      {records.map((r) => (
        <li key={r.sessionId} className="break-inside-avoid py-2">
          <FieldLine
            label="Date of service"
            value={utcStamp(new Date(r.startedAt))}
          />
          <FieldLine label="Client" value={notRecorded(printedName(r))} />
          <FieldLine label="Date of birth" value={notRecorded(r.dateOfBirth)} />
          <FieldLine label="Phone" value={notRecorded(r.phone)} />
          <FieldLine label="Email" value={notRecorded(r.email)} />
          <FieldLine label="Address" value={notRecorded(r.address)} />
          <FieldLine label="Service" value={notRecorded(r.modality)} />
          <FieldLine label="Operator" value={notRecorded(r.operatorName)} />
          <div className="mt-0.5">
            <p className="font-medium">Items used:</p>
            {r.areas.length === 0 ? (
              <p>No treatment areas charted.</p>
            ) : (
              <ul className="ml-4 list-disc">
                {r.areas.map((a, i) => (
                  <li key={`${r.sessionId}-${i}`}>
                    {a.name}
                    {a.probeLabel ? ` · ${a.probeLabel}` : ""}
                    {a.machineFrequency ? ` · ${a.machineFrequency}` : ""} · Lot
                    #:{" "}
                    {notRecorded(a.probeLotNumber)}
                    {a.minutesPerformed != null
                      ? ` · ${a.minutesPerformed} min`
                      : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {careProvided === null ? (
            <FieldLine label="Care provided" value="Care provided could not be loaded" />
          ) : careProvided.get(r.sessionId) ? (
            <FieldLine label="Care provided" value={(careProvided.get(r.sessionId) ?? []).join(", ")} />
          ) : null}
          <FieldLine
            label="Risks explained and aftercare information provided"
            value={
              r.aftercareExplainedAt
                ? `Yes (${utcStamp(new Date(r.aftercareExplainedAt))})`
                : "Not recorded"
            }
          />
          <HistoryLines
            events={audit.byRecord.get(r.sessionId)}
            unavailable={audit.unavailableRecordIds.has(r.sessionId)}
          />
          {photoCounts && (
            <p
              data-testid="linked-photos-note"
              className="mt-1 text-xs text-neutral-500 print:hidden"
            >
              {linkedPhotoLine(
                photoCounts.ok ? photoCounts.bySession.get(r.sessionId) : undefined,
              )}{" "}
              <Link
                href={`/clients/${r.clientId}/images`}
                className="underline hover:text-neutral-900"
              >
                View photos
              </Link>
            </p>
          )}
        </li>
      ))}
    </ul>
    </>
  );
}
