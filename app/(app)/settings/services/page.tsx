import { FormDirtyGuard } from "@/components/settings/form-dirty-guard";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { getAllServices, servicesHaveCalendarColor } from "@/lib/booking/queries";
import { groupServicesByModality } from "@/lib/booking/format";
import { sortServicesForSettings } from "@/lib/booking/service-order";
import { resolveTimeFormat, type TimeFormat } from "@/lib/booking/tz";
import { isServiceColorKey } from "@/lib/calendar/service-colors";
import { AFTERCARE_TEXT_MAX, serviceAftercareChoice } from "@/lib/postcare/visit-aftercare";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import type { Service } from "@/lib/types/database";
import { createServiceAction, toggleServiceActiveAction, updateServiceAction } from "./actions";
import { ServiceFields } from "./ServiceFields";
import { ServiceVisibilityForm } from "./ServiceFormControls";
import { ServiceOrderList, ServiceSaveForm } from "./ServiceOrderList";

type ServiceRow = Service & { postcare_aftercare_text?: string | null; postcare_auto_send?: boolean | null };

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
        <h2 tabIndex={-1} data-settings-heading className="text-2xl font-semibold tracking-tight outline-none">Service menu</h2>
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
          staffBooking: service.staff_booking,
          duration: service.default_duration_minutes,
          price: service.price_cents === null ? "Price not set" : `$${(service.price_cents / 100).toFixed(2)}`,
          colorKey: calendarColorAvailable && isServiceColorKey(service.calendar_color) ? service.calendar_color : null,
          editor: <ServiceForm service={service} calendarColorAvailable={calendarColorAvailable} timeFormat={timeFormat} studioAutoSend={studioAutoSend} />,
          visibility: (
            <ServiceVisibilityForm action={toggleServiceActiveAction} serviceId={service.id} serviceName={service.name} active={service.active} staffBooking={service.staff_booking} />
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
      <ServiceFields
        calendar={calendarColorAvailable ? { color: service?.calendar_color ?? "sky", timeFormat } : null}
        defaults={service && {
          name: service.name,
          duration: service.default_duration_minutes,
          priceDollars: service.price_cents == null ? null : service.price_cents / 100,
          modality: service.modality,
          description: service.description,
          preCareInstructions: service.pre_care_instructions,
          aftercare: "postcare_auto_send" in service ? {
            choice: serviceAftercareChoice(service.postcare_auto_send),
            text: service.postcare_aftercare_text ?? "",
            maxLength: AFTERCARE_TEXT_MAX,
            studioAutoSend,
          } : null,
        }}
      />
    </ServiceSaveForm>
  );
}
