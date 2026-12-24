"use client";

import { useActionState } from "react";

import { buttonClasses } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import type { WaitlistProfileActionResult } from "@/app/(app)/settings/waitlist/profile-actions";
import {
  AVAILABILITY_PREFERENCES,
  AVAILABILITY_PREFERENCE_LABEL,
  type AvailabilityPreference,
} from "@/lib/waitlist/join-profile";

export type AvailabilityFormAction = (
  prev: WaitlistProfileActionResult | null,
  formData: FormData,
) => Promise<WaitlistProfileActionResult>;

export type AvailabilityView =
  | { kind: "recorded"; preference: AvailabilityPreference; confirmedAtLabel: string | null }
  | { kind: "unrecorded" }
  | { kind: "unknown" };

export function EntryAvailability({
  entryId,
  entryName,
  availability,
  action,
  initialState = null,
}: {
  entryId: string;
  entryName: string;
  availability: AvailabilityView;
  action: AvailabilityFormAction;
  initialState?: WaitlistProfileActionResult | null;
}) {
  const [state, formAction, pending] = useActionState(action, initialState);
  const selectId = `availability-${entryId}`;
  const current = availability.kind === "recorded" ? availability.preference : null;

  return (
    <div className="flex flex-col gap-1" data-testid="entry-availability">
      {availability.kind === "unrecorded" && (
        <p className="text-sm text-fg-muted" data-testid="availability-unrecorded">
          Availability not recorded
        </p>
      )}
      {availability.kind === "recorded" && (
        <p className="text-sm text-fg-muted">
          <span data-testid="availability-current">
            Available {AVAILABILITY_PREFERENCE_LABEL[availability.preference].toLowerCase()}
          </span>
          {availability.confirmedAtLabel && (
            <>
              {" · "}
              <span className="text-fg-muted" data-testid="availability-confirmed">
                confirmed {availability.confirmedAtLabel}
              </span>
            </>
          )}
        </p>
      )}

      <form action={formAction} className="flex flex-wrap items-end gap-2">
        <input type="hidden" name="entry_id" value={entryId} />
        <div className="flex flex-col gap-1">
          <label htmlFor={selectId} className="text-xs text-fg-muted">
            {current === null ? "Record availability for" : "Update availability for"}{" "}
            {entryName}
          </label>
          <select
            id={selectId}
            name="preference"
            defaultValue={current ?? ""}
            className={fieldControlClass({ fullWidth: false })}
            data-testid="availability-select"
          >
            <option value="">Choose…</option>
            {AVAILABILITY_PREFERENCES.map((preference) => (
              <option key={preference} value={preference}>
                {AVAILABILITY_PREFERENCE_LABEL[preference]}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          disabled={pending}
          className={buttonClasses()}
          data-testid="availability-save"
        >
          {pending ? "Saving…" : current === null ? "Record" : "Update"}
        </button>
      </form>

      {state && !state.ok && (
        <p className="text-sm text-danger-fg" role="alert" data-testid="availability-error">
          {state.message}
        </p>
      )}
    </div>
  );
}
