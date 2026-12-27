import { FormDirtyGuard } from "@/components/settings/form-dirty-guard";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SectionLabel } from "@/components/ui/section-label";
import { getAllServices, servicesHaveCalendarColor } from "@/lib/booking/queries";
import { groupServicesByModality } from "@/lib/booking/format";
import { sortServicesForSettings } from "@/lib/booking/service-order";
import { resolveTimeFormat, type TimeFormat } from "@/lib/booking/tz";
import { isServiceColorKey } from "@/lib/calendar/service-colors";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { KNOWN_MODALITIES, type Service } from "@/lib/types/database";

type ServiceRow = Service & { postcare_aftercare_text?: string | null; postcare_auto_send?: boolean | null };
import { createServiceAction, toggleServiceActiveAction, updateServiceAction } from "./actions";
import { CalendarColorField, DurationField, ServiceVisibilityForm } from "./ServiceFormControls";
import { AFTERCARE_TEXT_MAX, serviceAftercareChoice } from "@/lib/postcare/visit-aftercare";
import { ServiceOrderList, ServiceSaveForm } from "./ServiceOrderList";

export default async function ServicesSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can manage services.</OwnerOnlyNotice>;
  }

  const [services, calendarColorAvailable] = await Promise.all([
    getAllServices(studio.id), servicesHaveCalendarColor(studio.id),
  ]);
  const timeFormat = resolveTimeFormat(studio);
  const orderedServices = sortServicesForSettings(services);
  const studioAutoSend = studio.postcare_delivery_mode === "auto_on_complete";
  return (
    <section className="min-w-0 space-y-4">
      <div>
        <h2 tabIndex={-1} data-settings-heading className="text-2xl font-semibold tracking-tight outline-hidden">Service menu</h2>
        <p className="mt-1 text-sm text-fg-muted">Set booking prices, durations, and the colour of each service on your calendar.</p>
      </div>
      <ServiceOrderList
        groups={groupServicesByModality(orderedServices.filter((s) => s.active)).map((group) => ({
          label: group.label, ids: group.services.map((s) => s.id),
        }))}
        rows={orderedServices.map((service) => ({
          id: service.id,
          name: service.name,
          active: service.active,
          duration: service.default_duration_minutes,
          price: service.price_cents === null ? "Price not set" : `$${(service.price_cents / 100).toFixed(2)}`,
          colorKey: calendarColorAvailable && isServiceColorKey(service.calendar_color) ? service.calendar_color : null,
          editor: <ServiceForm service={service} calendarColorAvailable={calendarColorAvailable} timeFormat={timeFormat} studioAutoSend={studioAutoSend} />,
          visibility: (
            <ServiceVisibilityForm action={toggleServiceActiveAction} serviceId={service.id} serviceName={service.name} active={service.active} />
          ),
        }))}
        createEditor={<ServiceForm calendarColorAvailable={calendarColorAvailable} timeFormat={timeFormat} />}
      />
    </section>
  );
}

function ServiceForm({ service, calendarColorAvailable, timeFormat, studioAutoSend = false }: {
  service?: ServiceRow;
  calendarColorAvailable: boolean;
  timeFormat: TimeFormat;
  studioAutoSend?: boolean;
}) {
  const name = service?.name ?? "";
  const duration = service?.default_duration_minutes ?? 60;
  return (
    <ServiceSaveForm
      serviceId={service?.id}
      title={service?.name ?? "Add a service"}
      saveAction={service ? updateServiceAction : createServiceAction}
    >
      {service ? (
        <FormDirtyGuard name={`service-edit-${service.id}`} token={Date.now().toString(36)} />
      ) : (
        <FormDirtyGuard name="service-create" token={Date.now().toString(36)} />
      )}
      {service && <input type="hidden" name="id" value={service.id} />}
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
                defaultValue={service?.price_cents != null ? service.price_cents / 100 : ""}
                className={fieldControlClass({ className: "pl-7 tabular-nums" })}
              />
            </div>
          </FieldLabel>
          <FieldLabel label="Modality" className="min-w-0">
            <select name="modality" defaultValue={service?.modality ?? ""} className={fieldControlClass()}>
              {KNOWN_MODALITIES.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
              {service?.modality && !KNOWN_MODALITIES.some((m) => m.value === service.modality) && (
                <option value={service.modality}>{service.modality}</option>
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
          <input name="description" defaultValue={service?.description ?? ""} className={fieldControlClass()} />
        </FieldLabel>
        {calendarColorAvailable && (
          <CalendarColorField
            name="calendar_color"
            defaultValue={service?.calendar_color ?? "sky"}
            previewName={name}
            previewDuration={duration}
            timeFormat={timeFormat}
          />
        )}
        <details className="group border-t border-line">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-sm font-medium [&::-webkit-details-marker]:hidden">
            <SectionLabel size="caption" tone="inherit">Care instructions</SectionLabel>
            <span aria-hidden className="mr-1 size-2 rotate-45 border-r border-b border-current group-open:-rotate-135" />
          </summary>
          <div className="space-y-4 pb-2">
            <FieldLabel label="Pre-appointment instructions" hint="Shown in confirmation and reminder emails and under Care instructions in the client portal.">
              <textarea name="pre_care_instructions" defaultValue={service?.pre_care_instructions ?? ""} rows={3} className={fieldControlClass()} />
            </FieldLabel>
            {service && "postcare_auto_send" in service && (
              <ServiceAftercareFields service={service} studioAutoSend={studioAutoSend} />
            )}
          </div>
        </details>
      </div>
    </ServiceSaveForm>
  );
}

function ServiceAftercareFields({ service, studioAutoSend }: { service: ServiceRow; studioAutoSend: boolean }) {
  return (
    <fieldset className="min-w-0 space-y-4 border-t border-line pt-4">
      <legend><SectionLabel size="caption">Aftercare email</SectionLabel></legend>
      <FieldLabel label="Send aftercare automatically" hint="Sent when a visit for this service is marked complete.">
        <select name="postcare_auto_send" defaultValue={serviceAftercareChoice(service.postcare_auto_send)} className={fieldControlClass()}>
          <option value="studio">Use the studio setting ({studioAutoSend ? "on" : "off"})</option>
          <option value="on">On for this service</option>
          <option value="off">Off for this service</option>
        </select>
      </FieldLabel>
      <FieldLabel label="Aftercare for this service" hint="Leave empty to use your studio aftercare. Warning signs and product tips stay studio-wide.">
        <textarea
          name="postcare_aftercare_text"
          defaultValue={service.postcare_aftercare_text ?? ""}
          rows={4}
          maxLength={AFTERCARE_TEXT_MAX}
          className={fieldControlClass()}
        />
      </FieldLabel>
    </fieldset>
  );
}
