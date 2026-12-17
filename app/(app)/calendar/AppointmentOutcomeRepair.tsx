"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { revertAppointmentOutcomeAction } from "./appointment-repair-actions";
import {
  MIN_REPAIR_REASON_LENGTH,
  type RevertibleStatus,
  type AppointmentRepairState,
} from "./appointment-repair-contract";

const STATUS_LABEL: Record<RevertibleStatus, string> = {
  completed: "Completed",
  no_show: "No-show",
  cancelled: "Cancelled",
};

export type AppointmentOutcomeRepairProps = {
  appointmentId: string;
  status: RevertibleStatus;
  repairState: AppointmentRepairState;
};

export function AppointmentOutcomeRepair({
  appointmentId,
  status,
  repairState,
}: AppointmentOutcomeRepairProps) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const replacement = repairState.repairable ? repairState.replacement : undefined;
  const [replacementId, setReplacementId] = useState("");

  const currentLabel = STATUS_LABEL[status];
  const reasonReady =
    reason.trim().length >= MIN_REPAIR_REASON_LENGTH && (!replacement || replacementId !== "");

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await revertAppointmentOutcomeAction({
        appointmentId,
        expectedStatus: status,
        reason,
        ...(replacement ? { replacementPractitionerId: replacementId } : {}),
      });
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setOpen(false);
      setReason("");
      router.refresh();
    });
  }

  return (
    <section className="flex flex-col gap-2 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800">
      <h2 className="text-xs font-medium uppercase tracking-wider text-neutral-500">
        Outcome
      </h2>
      <p className="text-neutral-700 dark:text-neutral-300">{currentLabel}</p>

      {!repairState.repairable ? (
        <p className="text-xs text-neutral-500">{repairState.reason}</p>
      ) : !open ? (
        <div className="flex flex-col gap-2">
          {replacement && (
            <p data-testid="outcome-repair-replacement-note" className="text-xs text-neutral-600 dark:text-neutral-400">
              {replacement.formerName} is no longer on the team. Choose who will see this client when you restore it.
            </p>
          )}
          <div>
          <button
            type="button"
            onClick={() => {
              setError(null);
              setOpen(true);
            }}
            className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-800 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-900"
          >
            Correct outcome
          </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-1 flex flex-col gap-3">
          <h3 className="text-sm font-medium text-neutral-900 dark:text-neutral-100">
            Correct appointment outcome
          </h3>
          <dl className="flex flex-col gap-1 text-xs text-neutral-600 dark:text-neutral-400">
            <div className="flex gap-2">
              <dt>Current status:</dt>
              <dd className="font-medium text-neutral-800 dark:text-neutral-200">
                {currentLabel}
              </dd>
            </div>
            <div className="flex gap-2">
              <dt>Restore to:</dt>
              <dd className="font-medium text-neutral-800 dark:text-neutral-200">
                Confirmed
              </dd>
            </div>
          </dl>

          {replacement && (
            <label className="flex flex-col gap-1">
              <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
                Restore with
              </span>
              {replacement.options.length === 0 ? (
                <span className="text-xs text-neutral-600 dark:text-neutral-400">
                  No practitioner is available. Invite one first.
                </span>
              ) : (
                <select
                  name="replacement"
                  data-testid="outcome-repair-replacement"
                  required
                  value={replacementId}
                  onChange={(e) => setReplacementId(e.target.value)}
                  className="min-h-[44px] rounded-md border border-neutral-300 bg-white px-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
                >
                  <option value="">Choose a practitioner</option>
                  {replacement.options.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.displayName}
                    </option>
                  ))}
                </select>
              )}
            </label>
          )}

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-neutral-700 dark:text-neutral-300">
              Reason
            </span>
            <textarea
              name="reason"
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="What was corrected, and why"
              className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
            />
          </label>

          <p className="text-xs text-neutral-500">
            This repair is recorded in the appointment audit history.
          </p>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              disabled={pending}
              className="rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-700 hover:bg-neutral-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-900"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={pending || !reasonReady}
              className="rounded-md border border-neutral-900 bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:border-neutral-100 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-200"
            >
              {pending ? "Restoring…" : "Restore appointment"}
            </button>
            {error && (
              <span className="text-xs text-red-700 dark:text-red-300">
                {error}
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
