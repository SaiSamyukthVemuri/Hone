"use client";

import { useRouter } from "next/navigation";
import { useOptimistic, useState, useTransition, type ReactNode } from "react";

import { Panel } from "@/components/ui/panel";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { SwitchRow } from "@/components/ui/switch";
import { UI_TRANSITION, cx } from "@/components/ui/control-base";
import { BOOKING_PATHS, INTAKE_LABEL, INTAKE_STATES, PATH_LABEL, asksIntake, choicesQuery, type BookingPath, type IntakeState, type JourneyChoices as Choices } from "@/lib/message-preview/choices";

function Moment({ type, name, value, min, max, onPick }: { type: "date" | "time"; name: string; value: string; min?: string; max?: string; onPick: (value: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      type={type}
      name={name}
      className={fieldControlClass()}
      min={min}
      max={max}
      value={draft ?? value}
      onChange={(e) => {
        const next = e.target.value;
        const fits = next !== "" && (!min || next >= min) && (!max || next <= max);
        setDraft(fits ? null : next);
        if (fits) onPick(next);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export function JourneyChoices({ choices, services, bounds, children }: {
  choices: Choices;
  services: ReadonlyArray<{ id: string; name: string }>;
  bounds: { min: string; max: string };
  children: ReactNode;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [shown, show] = useOptimistic(choices);
  const choose = (change: Partial<Choices>) => {
    const next = { ...shown, ...change };
    startTransition(() => {
      show(next);
      router.replace(`/message-preview?${choicesQuery(next)}`, { scroll: false });
    });
  };
  const control = fieldControlClass();
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <Panel title="The visit">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1fr)]">
          <FieldLabel label="Service">
            <select name="service" className={control} value={shown.serviceId} onChange={(e) => choose({ serviceId: e.target.value })}>
              {services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </FieldLabel>
          <FieldLabel label="How it is booked">
            <select name="how" className={control} value={shown.path} onChange={(e) => choose({ path: e.target.value as BookingPath })}>
              {BOOKING_PATHS.map((p) => <option key={p} value={p}>{PATH_LABEL[p]}</option>)}
            </select>
          </FieldLabel>
          <FieldLabel label="Visit date">
            <Moment type="date" name="date" min={bounds.min} max={bounds.max} value={shown.date} onPick={(date) => choose({ date })} />
          </FieldLabel>
          <FieldLabel label="Visit time">
            <Moment type="time" name="time" value={shown.time} onPick={(time) => choose({ time })} />
          </FieldLabel>
          {asksIntake(shown.path) ? (
            <FieldLabel label="Intake form">
              <select name="intake" className={control} value={shown.intake} onChange={(e) => choose({ intake: e.target.value as IntakeState })}>
                {INTAKE_STATES.map((s) => <option key={s} value={s}>{INTAKE_LABEL[s]}</option>)}
              </select>
            </FieldLabel>
          ) : null}
          <SwitchRow name="texts" label="Client agreed to texts" checked={shown.agreedToTexts} onChange={(e) => choose({ agreedToTexts: e.target.checked })} />
        </div>
      </Panel>
      <div>
        <p role="status" className="sr-only">{pending ? "Updating the messages…" : ""}</p>
        <div aria-busy={pending} className={cx(UI_TRANSITION, pending && "opacity-60")}>{children}</div>
      </div>
    </div>
  );
}
