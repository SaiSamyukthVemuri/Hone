import { FormDirtyGuard } from "@/components/settings/form-dirty-guard";
import { updatePublicPractitionerChoiceAction } from "./actions";
import { SaveButton } from "./SaveButton";

export function PractitionerChoiceSetting({
  enabled,
  capacityEnabled,
  capacityBookingEnabled,
  bookingStepsEnabled,
}: {
  enabled: boolean;
  capacityEnabled: boolean;
  capacityBookingEnabled: boolean;
  bookingStepsEnabled: boolean;
}) {
  const paused = capacityEnabled && !capacityBookingEnabled;
  return (
    <section id="practitioner-choice" className="flex scroll-mt-36 flex-col gap-3">
      <form action={updatePublicPractitionerChoiceAction} className="flex max-w-2xl flex-col gap-3">
        <FormDirtyGuard name="booking-practitioner-choice" token={Date.now().toString(36)} />
        <label className="flex cursor-pointer items-start gap-3 rounded-md border border-neutral-200 p-3">
          <input
            type="checkbox"
            name="public_practitioner_choice_enabled"
            defaultChecked={enabled}
            className="mt-1"
          />
          <span className="flex flex-col gap-0.5">
            <span className="text-sm font-medium">Let clients choose a practitioner</span>
            <span className="text-xs text-neutral-600">
              New clients booking a first visit can pick a practitioner or Any available. Only practitioners who
              offer the service and have a name set in their profile are listed, and their email addresses are never
              shown.
            </span>
          </span>
        </label>
        {paused && (
          <p className="text-xs text-neutral-600">
            Practitioner booking is paused for your studio, so your booking page won&rsquo;t offer this choice until
            it resumes, even when this is on.
          </p>
        )}
        {!bookingStepsEnabled && (
          <p className="text-xs text-neutral-600">
            Your booking page doesn&rsquo;t offer this choice yet. It comes with the new booking steps.
          </p>
        )}
        <SaveButton idleLabel="Save practitioner choice" />
      </form>
    </section>
  );
}
