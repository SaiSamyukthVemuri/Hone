"use client";

import { useEffect, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { actionFailureMessage, isActionFailure, type ActionResult } from "@/lib/actions/action-result";
import { fieldControlClass } from "@/components/ui/field";
import { FOCUS_RING, LEAF_CONTROL_PRESS } from "@/components/ui/control-base";
import {
  SERVICE_COLOR_KEYS,
  isServiceColorKey,
  serviceColorClasses,
  type ServiceColorKey,
} from "@/lib/calendar/service-colors";
import { formatClockLabel, minutesToHHMM, type TimeFormat } from "@/lib/booking/tz";

const DURATION_PRESETS_MINUTES: ReadonlyArray<number> = [15, 30, 45, 60, 90];

const COLOR_SWATCH: Record<ServiceColorKey, string> = {
  amber: "bg-amber-400",
  emerald: "bg-emerald-600",
  teal: "bg-teal-400",
  sky: "bg-sky-400",
  indigo: "bg-indigo-600",
  violet: "bg-violet-400",
  orange: "bg-orange-600",
  lime: "bg-lime-500",
  fuchsia: "bg-fuchsia-600",
  slate: "bg-slate-500",
};

export function ServiceColorDot({ colorKey }: { colorKey?: string | null }) {
  const color = isServiceColorKey(colorKey) ? COLOR_SWATCH[colorKey] : "bg-neutral-400";
  return <span aria-hidden="true" className={`inline-block size-3 shrink-0 rounded-full ${color}`} />;
}

export function CalendarColorField({
  name,
  defaultValue,
  previewName = "",
  previewDuration = 60,
  timeFormat = "12h",
}: {
  name: string;
  defaultValue?: string | null;
  previewName?: string;
  previewDuration?: number;
  timeFormat?: TimeFormat;
}) {
  const initial = isServiceColorKey(defaultValue) ? defaultValue : "sky";
  const [value, setValue] = useState(initial);
  const [serviceName, setServiceName] = useState(previewName);
  const [duration, setDuration] = useState(String(previewDuration));
  const hidden = useRef<HTMLInputElement>(null);
  const previous = useRef(value);

  useEffect(() => {
    if (previous.current !== value) {
      previous.current = value;
      hidden.current?.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }, [value]);

  useEffect(() => {
    const form = hidden.current?.form;
    if (!form) return;
    const update = (event: Event) => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement)) return;
      if (field.name === "name") setServiceName(field.value);
      if (field.name === "default_duration_minutes") setDuration(field.value);
    };
    const reset = () => {
      if (form.elements.namedItem("id")) return;
      setServiceName(previewName);
      setDuration(String(previewDuration));
      previous.current = initial;
      setValue(initial);
    };
    form.addEventListener("input", update);
    form.addEventListener("reset", reset);
    return () => {
      form.removeEventListener("input", update);
      form.removeEventListener("reset", reset);
    };
  }, [initial, previewName, previewDuration]);

  const minutes = Number(duration);
  const start = formatClockLabel("09:00", timeFormat);
  const end = Number.isInteger(minutes) && minutes >= 5 && minutes <= 480
    ? formatClockLabel(minutesToHHMM(9 * 60 + minutes), timeFormat)
    : null;

  return (
    <div className="@container min-w-0 space-y-2">
      <fieldset className="min-w-0">
        <legend className="text-sm font-semibold">Calendar colour</legend>
        <input ref={hidden} type="hidden" name={name} value={value} />
        <div className="mt-1.5 grid grid-cols-3 gap-1 @min-[16rem]:grid-cols-4 @min-[19.25rem]:grid-cols-5 @min-[40rem]:grid-cols-10">
          {SERVICE_COLOR_KEYS.map((key) => {
            const selected = value === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setValue(key)}
                aria-pressed={selected}
                aria-label={`Calendar color: ${key}`}
                className={`flex min-h-11 min-w-0 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border py-1 text-xs capitalize @min-[29rem]:@max-[40rem]:flex-row ${FOCUS_RING} ${LEAF_CONTROL_PRESS} ${
                  selected
                    ? "border-fg bg-surface-sunken font-semibold shadow-[inset_0_0_0_1px_currentColor]"
                    : "border-line-strong bg-surface hover:bg-surface-sunken"
                }`}
              >
                <span aria-hidden="true" className={`size-3 rounded-full ${COLOR_SWATCH[key]}`} />
                {key}
              </button>
            );
          })}
        </div>
      </fieldset>
      <figure aria-label="Calendar preview" className="min-w-0">
        <div data-testid="service-calendar-preview" className={`flex flex-wrap items-center justify-between gap-x-3 rounded-md border-l-4 px-3 py-2 ${serviceColorClasses(value)}`}>
          <strong className="wrap-anywhere text-sm font-semibold">{serviceName.trim() || "New service"}</strong>
          <span className="text-xs tabular-nums">{start}{end && ` – ${end}`}</span>
        </div>
      </figure>
    </div>
  );
}

export function DurationField({
  name,
  defaultValue,
  required,
}: {
  name: string;
  defaultValue?: number;
  required?: boolean;
}) {
  const ref = useRef<HTMLInputElement | null>(null);
  const [value, setValue] = useState<string>(
    defaultValue != null ? String(defaultValue) : "",
  );

  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const reset = () => {
      if (!form.elements.namedItem("id")) setValue(defaultValue == null ? "" : String(defaultValue));
    };
    form.addEventListener("reset", reset);
    return () => form.removeEventListener("reset", reset);
  }, [defaultValue]);

  function applyPreset(minutes: number) {
    setValue(String(minutes));
    const el = ref.current;
    if (el) {
      el.value = String(minutes);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex min-w-0 flex-auto basis-[236px] flex-wrap gap-1">
        {DURATION_PRESETS_MINUTES.map((m) => {
          const selected = value === String(m);
          return (
            <button
              key={m}
              type="button"
              onClick={() => applyPreset(m)}
              aria-pressed={selected}
              className={`min-h-11 min-w-11 flex-1 cursor-pointer rounded-md border px-2 py-1.5 text-sm tabular-nums ${FOCUS_RING} ${LEAF_CONTROL_PRESS} ${
                selected
                  ? "border-accent bg-accent text-on-accent"
                  : "border-line-strong bg-surface text-fg hover:bg-surface-sunken"
              }`}
            >
              {m}
            </button>
          );
        })}
      </div>
      <div className="relative">
        <input
          ref={ref}
          name={name}
          aria-label="Duration in minutes"
          type="number"
          min={5}
          max={480}
          step={5}
          required={required}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="60"
          className={fieldControlClass({ fullWidth: false, className: "w-28 pr-10 tabular-nums" })}
        />
        <span aria-hidden className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-xs text-fg-muted">min</span>
      </div>
    </div>
  );
}

export function ToggleActiveSubmitButton({ active, pending: pendingOverride }: { active: boolean; pending?: boolean }) {
  const status = useFormStatus();
  const pending = pendingOverride ?? status.pending;
  const idle = active ? "Hide from booking" : "Show in booking";
  const busy = active ? "Hiding…" : "Showing…";
  return (
    <Button type="submit" pending={pending} busyLabel={busy}>
      {idle}
    </Button>
  );
}

export function ServiceVisibilityForm({ action, serviceId, serviceName, active }: {
  action: (formData: FormData) => Promise<ActionResult>;
  serviceId: string;
  serviceName: string;
  active: boolean;
}) {
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  return (
    <form
      action={action as unknown as (formData: FormData) => Promise<void>}
      onSubmit={async (event) => {
        event.preventDefault();
        if (submitting.current) return;
        submitting.current = true;
        setPending(true);
        setMessage(null);
        try {
          const result = await action(new FormData(event.currentTarget));
          if (isActionFailure(result)) {
            setMessage({ kind: "error", text: result.error });
            return;
          }
          setMessage({ kind: "ok", text: active ? `${serviceName} is now hidden from booking.` : `${serviceName} is now shown in booking.` });
        } catch (err) {
          setMessage({ kind: "error", text: actionFailureMessage(err, "Could not change this service. Check your connection and try again.") });
        } finally {
          submitting.current = false;
          setPending(false);
        }
      }}
    >
      <input type="hidden" name="id" value={serviceId} />
      <input type="hidden" name="active" value={active ? "false" : "true"} />
      <ToggleActiveSubmitButton active={active} pending={pending} />
      <p role={message?.kind === "error" ? "alert" : "status"} className="mt-1 text-xs text-fg-muted empty:hidden">{message?.text ?? ""}</p>
    </form>
  );
}
