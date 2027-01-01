"use client";

import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SectionLabel } from "@/components/ui/section-label";
import type { TimeFormat } from "@/lib/booking/tz";
import type { ServiceAftercareChoice } from "@/lib/postcare/visit-aftercare";
import { KNOWN_MODALITIES } from "@/lib/types/database";
import { CalendarColorField, DurationField } from "./ServiceFormControls";

type AftercareDefaults = {
  choice: ServiceAftercareChoice;
  text: string;
  maxLength: number;
  studioAutoSend: boolean;
};

export function ServiceFields({ calendar, defaults }: {
  calendar: { color: string; timeFormat: TimeFormat } | null;
  defaults?: {
    name: string;
    duration: number;
    priceDollars: number | null;
    modality: string | null;
    description: string | null;
    preCareInstructions: string | null;
    aftercare: AftercareDefaults | null;
  };
}) {
  const name = defaults?.name ?? "";
  const duration = defaults?.duration ?? 60;
  return (
    <div className={calendar ? "grid min-w-0 @[655px]/editor:grid-cols-[minmax(0,.95fr)_minmax(0,1.05fr)]" : ""}>
      {calendar && (
        <div className="min-w-0 border-b border-line p-4 @[655px]/editor:border-r @[655px]/editor:border-b-0">
          <CalendarColorField
            name="calendar_color"
            defaultValue={calendar.color}
            previewName={name}
            previewDuration={duration}
            timeFormat={calendar.timeFormat}
          />
        </div>
      )}
      <div className="min-w-0 space-y-4 p-4">
        <SectionLabel as="h4">Service details</SectionLabel>
        <FieldLabel label="Service name" required>
          <input name={defaults ? "name" : "new_service_name"} defaultValue={name} required placeholder="e.g. Electrolysis 30 min" className={fieldControlClass()} />
        </FieldLabel>
        {!defaults && (
          <fieldset className="min-w-0">
            <legend><SectionLabel size="caption">Booking visibility</SectionLabel></legend>
            <div className="flex flex-wrap gap-x-5">
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name="visibility" value="public" required className="size-4 accent-fg" />
                Public
              </label>
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                <input type="radio" name="visibility" value="staff_only" required className="size-4 accent-fg" />
                Staff only
              </label>
            </div>
            <p className="text-xs text-fg-muted">
              Public services appear on your booking page. Staff-only services can never be published.
              Booked clients can still see their appointment details.
            </p>
          </fieldset>
        )}
        <fieldset className="min-w-0 space-y-1.5">
          <legend><SectionLabel size="caption">Duration</SectionLabel></legend>
          <DurationField name="default_duration_minutes" defaultValue={duration} required />
        </fieldset>
        <div className="grid gap-4 @[810px]/editor:grid-cols-2">
          <FieldLabel label="Price">
            <div className="relative">
              <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-muted">$</span>
              <input
                name="price_dollars" type="number" min={0} step="0.01" inputMode="decimal"
                defaultValue={defaults?.priceDollars ?? ""}
                className={fieldControlClass({ className: "pl-7 tabular-nums" })}
              />
            </div>
          </FieldLabel>
          <FieldLabel label="Modality">
            <select name="modality" defaultValue={defaults?.modality ?? ""} className={fieldControlClass()}>
              {KNOWN_MODALITIES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              {defaults?.modality && !KNOWN_MODALITIES.some((m) => m.value === defaults.modality) && (
                <option value={defaults.modality}>{defaults.modality}</option>
              )}
              <option value="">Other</option>
            </select>
          </FieldLabel>
        </div>
        <details className="group border-t border-line">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
            <span aria-hidden className="size-2 -rotate-45 border-r border-b border-current group-open:rotate-45" />
            Booking description &amp; care instructions
          </summary>
          <div className="space-y-4 pb-2">
            <FieldLabel label="Booking description">
              <input name="description" defaultValue={defaults?.description ?? ""} className={fieldControlClass()} />
            </FieldLabel>
            <FieldLabel label="Pre-appointment instructions" hint="Shown in confirmation and reminder emails and under Care instructions in the client portal.">
              <textarea name="pre_care_instructions" defaultValue={defaults?.preCareInstructions ?? ""} rows={3} className={fieldControlClass()} />
            </FieldLabel>
            {defaults?.aftercare && <ServiceAftercareFields {...defaults.aftercare} />}
          </div>
        </details>
      </div>
    </div>
  );
}

function ServiceAftercareFields({ choice, text, maxLength, studioAutoSend }: AftercareDefaults) {
  return (
    <fieldset className="min-w-0 space-y-4 border-t border-line pt-4">
      <legend><SectionLabel size="caption">Aftercare email</SectionLabel></legend>
      <FieldLabel label="Send aftercare automatically" hint="Sent when a visit for this service is marked complete.">
        <select name="postcare_auto_send" defaultValue={choice} className={fieldControlClass()}>
          <option value="studio">Use the studio setting ({studioAutoSend ? "on" : "off"})</option>
          <option value="on">On for this service</option>
          <option value="off">Off for this service</option>
        </select>
      </FieldLabel>
      <FieldLabel label="Aftercare for this service" hint="Leave empty to use your studio aftercare. Warning signs and product tips stay studio-wide.">
        <textarea
          name="postcare_aftercare_text"
          defaultValue={text}
          rows={4}
          maxLength={maxLength}
          className={fieldControlClass()}
        />
      </FieldLabel>
    </fieldset>
  );
}
