"use client";

import { useFormStatus } from "react-dom";
import { useSyncExternalStore } from "react";
import { Spinner } from "@/components/ui/spinner";
import {
  cx,
  CONTROL_DISABLED,
  FOCUS_RING,
  LEAF_CONTROL_PRESS,
} from "@/components/ui/control-base";
import { startSessionAction } from "./actions";

type Modality = "electrolysis" | "laser";

const MODALITIES: ReadonlyArray<{
  modality: Modality;
  title: string;
  description: string;
}> = [
  {
    modality: "electrolysis",
    title: "Electrolysis",
    description: "Areas, machine settings, probe and treatment response.",
  },
  {
    modality: "laser",
    title: "Laser",
    description: "Zone, fluence, pulse width and spot size.",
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
  charted = [],
}: {
  clientId: string;
  appointmentId: string | null;
  charted?: readonly Modality[];
}) {
  const hydrated = useHydrated();
  return (
    <form
      action={startSessionAction}
      className="grid gap-2.5"
      data-hydrated={hydrated ? "true" : undefined}
    >
      <input type="hidden" name="client_id" value={clientId} />
      {appointmentId && (
        <input type="hidden" name="appointment_id" value={appointmentId} />
      )}
      {MODALITIES.map((m) => (
        <ModalityCard key={m.modality} {...m} description={charted.includes(m.modality) ? "Opens the existing chart." : m.description} />
      ))}
    </form>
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
        "flex min-h-[5.25rem] w-full items-center gap-3 rounded-lg border border-neutral-300 bg-white px-4 py-3.5 text-left",
        "hover:border-neutral-900 hover:bg-neutral-50",
        "dark:border-neutral-800 dark:bg-neutral-950 dark:hover:border-neutral-100 dark:hover:bg-neutral-900",
        FOCUS_RING,
        CONTROL_DISABLED,
        LEAF_CONTROL_PRESS,
      )}
    >
      <span aria-hidden="true" className="grid size-10 shrink-0 place-items-center rounded-lg border border-neutral-200 bg-neutral-50 text-lg text-neutral-700 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200">
        {modality === "electrolysis" ? "ϟ" : "✦"}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="relative block text-sm text-neutral-500 dark:text-neutral-400">
          <span className={isChosen ? "opacity-0" : undefined}>{description}</span>
          {isChosen && (
            <span aria-hidden="true" className="absolute inset-0 flex items-start">
              Starting session…
            </span>
          )}
        </span>
      </span>
      <span
        aria-hidden="true"
        className={cx(
          "ml-auto inline-flex size-4 shrink-0 items-center justify-center",
          isChosen ? null : "after:size-2 after:rotate-45 after:border-t-2 after:border-r-2 after:border-neutral-500",
        )}
      >
        {isChosen ? <Spinner size="sm" /> : null}
      </span>
    </button>
  );
}
