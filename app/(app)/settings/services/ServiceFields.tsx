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
    <div className="min-w-0 space-y-3 px-4 pb-3">
      <div className="grid gap-3 @[280px]/editor:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @[520px]/editor:grid-cols-[minmax(0,1fr)_7rem_10rem]">
        <FieldLabel label="Service name" required className="col-span-full min-w-0 @[520px]/editor:col-span-1">
          <input name="name" defaultValue={name} required placeholder="e.g. Electrolysis 30 min" className={fieldControlClass()} />
        </FieldLabel>
        <FieldLabel label="Price" className="min-w-0">
          <div className="relative">
            <span aria-hidden className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-fg-muted">$</span>
            <input
              name="price_dollars" type="number" min={0} step="0.01" inputMode="decimal"
              defaultValue={defaults?.priceDollars ?? ""}
              className={fieldControlClass({ className: "pl-7 tabular-nums" })}
            />
          </div>
        </FieldLabel>
        <FieldLabel label="Modality" className="min-w-0">
          <select name="modality" defaultValue={defaults?.modality ?? ""} className={fieldControlClass()}>
            {KNOWN_MODALITIES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
            {defaults?.modality && !KNOWN_MODALITIES.some((m) => m.value === defaults.modality) && (
              <option value={defaults.modality}>{defaults.modality}</option>
            )}
            <option value="">Other</option>
          </select>
        </FieldLabel>
      </div>
      <fieldset className="min-w-0 space-y-1.5">
        <legend><SectionLabel size="caption">Duration (minutes)</SectionLabel></legend>
        <DurationField name="default_duration_minutes" defaultValue={duration} required />
      </fieldset>
      <FieldLabel label="Booking description">
        <input name="description" defaultValue={defaults?.description ?? ""} className={fieldControlClass()} />
      </FieldLabel>
      {calendar && (
        <CalendarColorField
          name="calendar_color"
          defaultValue={calendar.color}
          previewName={name}
          previewDuration={duration}
          timeFormat={calendar.timeFormat}
        />
      )}
      <details className="group border-t border-line">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <SectionLabel size="caption" tone="inherit">Care instructions</SectionLabel>
          <span aria-hidden className="mr-1 size-2 rotate-45 border-r border-b border-current group-open:-rotate-135" />
        </summary>
        <div className="space-y-4 pb-2">
          <FieldLabel label="Pre-appointment instructions" hint="Shown in confirmation and reminder emails and under Care instructions in the client portal.">
            <textarea name="pre_care_instructions" defaultValue={defaults?.preCareInstructions ?? ""} rows={3} className={fieldControlClass()} />
          </FieldLabel>
          {defaults?.aftercare && <ServiceAftercareFields {...defaults.aftercare} />}
        </div>
      </details>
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
