"use client";

import { useFormStatus } from "react-dom";
import { useActionState, useSyncExternalStore } from "react";
import { Spinner } from "@/components/ui/spinner";
import {
  cx,
  CONTROL_DISABLED,
  FOCUS_RING,
} from "@/components/ui/control-base";
import { startSessionAction, type StartSessionRefusal } from "./actions";
import { StartSessionRefusalNotice } from "./StartSessionRefusalNotice";

type Modality = "electrolysis" | "laser";

const MODALITIES: ReadonlyArray<{
  modality: Modality;
  title: string;
  description: string;
}> = [
  {
    modality: "electrolysis",
    title: "Electrolysis",
    description: "Area, probe, mode, intensity, duration.",
  },
  {
    modality: "laser",
    title: "Laser",
    description: "Zone, fluence, pulse width, spot size.",
  },
];

const subscribeToNothing = () => () => {};

function useHydrated(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
}

export function ModalityPicker({
  clientId,
  appointmentId,
}: {
  clientId: string;
  appointmentId: string | null;
}) {
  const hydrated = useHydrated();
  const [refusal, startAction] = useActionState(
    async (_previous: StartSessionRefusal | null, formData: FormData) => (await startSessionAction(formData)) ?? null,
    null,
  );
  return (
    <>
    {refusal && <StartSessionRefusalNotice refusal={refusal} />}
    <form
      action={startAction}
      className="grid gap-4 md:grid-cols-2"
      data-hydrated={hydrated ? "true" : undefined}
    >
      <input type="hidden" name="client_id" value={clientId} />
      {appointmentId && (
        <input type="hidden" name="appointment_id" value={appointmentId} />
      )}
      {MODALITIES.map((m) => (
        <ModalityCard key={m.modality} {...m} />
      ))}
    </form>
    </>
  );
}

function ModalityCard({
  modality,
  title,
  description,
}: {
  modality: Modality;
  title: string;
  description: string;
}) {
  const { pending, data } = useFormStatus();

  const chosen = pending ? data?.get("modality") : null;
  const isChosen = chosen === modality;

  return (
    <button
      type="submit"
      name="modality"
      value={modality}
      disabled={pending}
      aria-busy={isChosen || undefined}
      data-pending={isChosen ? "true" : undefined}
      data-modality={modality}
      className={cx(
        "flex w-full flex-col items-start gap-2 rounded-lg border border-neutral-200 bg-white px-5 py-6 text-left transition",
        "hover:border-neutral-900 hover:bg-neutral-50",
        "dark:border-neutral-800 dark:bg-neutral-950 dark:hover:border-neutral-100 dark:hover:bg-neutral-900",
        FOCUS_RING,
        CONTROL_DISABLED,
      )}
    >
      <span className="flex w-full items-center gap-2">
        <span className="text-lg font-medium">{title}</span>
        <span
          aria-hidden="true"
          className="ml-auto inline-flex size-4 shrink-0 items-center justify-center"
        >
          {isChosen ? <Spinner size="sm" /> : null}
        </span>
      </span>

      <span className="relative block w-full text-sm text-neutral-500">
        <span className={isChosen ? "opacity-0" : undefined}>{description}</span>
        {isChosen && (
          <span aria-hidden="true" className="absolute inset-0 flex items-start">
            Starting session…
          </span>
        )}
      </span>
    </button>
  );
}
