import { PendingGetForm, PendingSubmit } from "@/components/pending-get-form";
import { buttonClasses } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { filterQuery, RANGE_LABEL, RANGES, STATE_LABEL, STATES, type Filters as F } from "@/lib/commissions/report";

import { More } from "./parts";

export function Filters({ base, filters, people, services }: { base: string; filters: F; people?: readonly { id: string; name: string }[]; services: readonly { id: string; name: string }[] }) {
  const quick = RANGES.filter((r) => r !== "custom");
  const narrowed = filters.range === "custom" || filters.practitioner !== null || filters.service !== null || filters.state !== null;
  return (
    <div className="flex flex-col gap-1 print:hidden">
      <SegmentedControl kind="links" label="Dates" current={filters.range === "custom" ? null : filters.range} currentIs="true" as="group"
        items={quick.map((r) => ({ key: r, label: RANGE_LABEL[r], href: `${base}${filterQuery(filters, { range: r })}`, scroll: false }))} />
      <More label="Other dates and filters" open={narrowed}>
      <PendingGetForm action={base} key={filterQuery(filters)} className="flex flex-wrap items-end gap-3" aria-label="Filter commissions">
        <input type="hidden" name="range" value="custom" />
        <FieldLabel label="From"><input type="date" name="from" defaultValue={filters.period.start} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
        <FieldLabel label="To"><input type="date" name="to" defaultValue={filters.period.end} className={fieldControlClass({ fullWidth: false })} /></FieldLabel>
        {people && (
          <FieldLabel label="Practitioner">
            <select name="who" defaultValue={filters.practitioner ?? ""} className={fieldControlClass({ fullWidth: false })}>
              <option value="">Everyone</option>
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </FieldLabel>
        )}
        <FieldLabel label="Service">
          <select name="service" defaultValue={filters.service ?? ""} className={fieldControlClass({ fullWidth: false, className: "max-w-56" })}>
            <option value="">All services</option>
            {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </FieldLabel>
        <FieldLabel label="Payment">
          <select name="state" defaultValue={filters.state ?? ""} className={fieldControlClass({ fullWidth: false })}>
            <option value="">All</option>
            {STATES.map((s) => <option key={s} value={s}>{STATE_LABEL[s]}</option>)}
          </select>
        </FieldLabel>
        <PendingSubmit className={buttonClasses()}>Show</PendingSubmit>
      </PendingGetForm>
      </More>
      {filters.notice && <p role="status" className="text-sm text-warning-fg">{filters.notice}</p>}
    </div>
  );
}
