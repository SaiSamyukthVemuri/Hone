import { useId } from "react";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import {
  TREATMENT_AREA_REGIONS,
  treatmentAreaLabel,
  type TreatmentAreaId,
} from "@/lib/waitlist/treatment-area-catalog";
import { AREAS_HELP, AREAS_LEGEND } from "@/lib/waitlist/join-copy";

const MUTED = "#6B6B6B";
const INK = "#0A0A0A";

export function TreatmentAreaPicker({
  selected,
  onToggle,
  error,
  disabled = false,
}: {
  selected: ReadonlyArray<TreatmentAreaId>;
  onToggle: (id: TreatmentAreaId, next: boolean) => void;
  error?: string | null;
  disabled?: boolean;
}) {
  const helpId = useId();
  const errorId = useId();
  const chosen = new Set<TreatmentAreaId>(selected);

  return (
    <fieldset
      className="flex w-full max-w-full flex-col gap-3 border-0 p-0"
      data-testid="waitlist-area-picker"
      aria-describedby={error ? `${helpId} ${errorId}` : helpId}
      aria-invalid={error ? true : undefined}
      disabled={disabled}
    >
      <legend className="text-[12px] uppercase tracking-[0.1em]" style={{ color: MUTED }}>
        {AREAS_LEGEND} <span aria-hidden="true">*</span>
      </legend>
      <p id={helpId} className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
        {AREAS_HELP}
      </p>

      {TREATMENT_AREA_REGIONS.map((group) => (
        <div key={group.region} className="flex flex-col gap-1">
          <p
            className="text-[12px] uppercase tracking-[0.08em]"
            style={{ color: MUTED }}
            data-testid={`waitlist-area-region-${group.region}`}
          >
            {group.region}
          </p>
          <div className="flex flex-col">
            {group.areaIds.map((id) => {
              const isChosen = chosen.has(id);
              return (
                <label
                  key={id}
                  data-testid={`waitlist-area-option-${id}`}
                  data-selected={isChosen ? "true" : "false"}
                  className={cx(
                    CONTROL_MIN_TOUCH,
                    "w-full cursor-pointer justify-start gap-3 py-1 text-[15px]",
                    disabled && "cursor-not-allowed opacity-60",
                  )}
                  style={{ color: INK }}
                >
                  <input
                    type="checkbox"
                    name="treatment_area_ids"
                    value={id}
                    checked={isChosen}
                    disabled={disabled}
                    onChange={(e) => onToggle(id, e.target.checked)}
                    className={cx("h-5 w-5 shrink-0 accent-black", FOCUS_RING)}
                  />
                  <span>{treatmentAreaLabel(id)}</span>
                </label>
              );
            })}
          </div>
        </div>
      ))}

      {error && (
        <span
          id={errorId}
          role="alert"
          data-testid="waitlist-area-error"
          className="text-[13px] text-red-600"
        >
          {error}
        </span>
      )}
    </fieldset>
  );
}
