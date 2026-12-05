"use client";

import { useState, useTransition } from "react";
import {
  restoreStudioAction,
  suspendStudioAction,
  type StudioSuspensionActionResult,
} from "./suspension-actions";

// HON-83. Suspend / Restore with a required reason and an explicit confirmation naming the
// studio. The request id is minted when the confirmation opens and kept across retries, so a
// double click or a retry after a lost response is answered with the first outcome.

const OUTCOME_COPY: Record<string, string> = {
  suspended: "Suspended. Staff, clients and public booking are now refused.",
  restored: "Restored. Staff, clients and public booking work again.",
  already_suspended: "This studio was already suspended. Nothing changed.",
  already_active: "This studio was already active. Nothing changed.",
  replayed: "This request was already applied. Nothing changed.",
};

function newRequestId(): string {
  return globalThis.crypto.randomUUID();
}

export function SuspensionControl({
  studioId,
  studioName,
  suspended,
}: {
  studioId: string;
  studioName: string;
  suspended: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [result, setResult] = useState<StudioSuspensionActionResult | null>(null);
  const [pending, startTransition] = useTransition();

  const verb = suspended ? "Restore" : "Suspend";
  const trimmed = reason.trim();

  function begin() {
    setOpen(true);
    setReason("");
    setResult(null);
    setRequestId(newRequestId());
  }

  function cancel() {
    setOpen(false);
    setReason("");
    setRequestId(null);
  }

  function submit() {
    if (!requestId || trimmed.length < 3) return;
    const form = new FormData();
    form.set("studioId", studioId);
    form.set("reason", trimmed);
    form.set("requestId", requestId);
    startTransition(async () => {
      let res: StudioSuspensionActionResult;
      try {
        res = suspended ? await restoreStudioAction(form) : await suspendStudioAction(form);
      } catch {
        res = { ok: false, message: "No answer from the server. Try again: a retry cannot apply the change twice." };
      }
      setResult(res);
      if (res.ok) {
        setOpen(false);
        setReason("");
        setRequestId(null);
      }
    });
  }

  return (
    <div className="flex flex-col gap-3" data-testid="studio-suspension-control">
      {!open && (
        <div>
          <button
            type="button"
            onClick={begin}
            className={
              suspended
                ? "inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 py-2 text-sm font-medium text-neutral-800 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-100 dark:hover:bg-neutral-900"
                : "inline-flex min-h-[44px] items-center justify-center rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
            }
          >
            {verb} studio…
          </button>
        </div>
      )}

      {open && (
        <div className="flex flex-col gap-3 rounded-md border border-neutral-300 p-4 dark:border-neutral-700">
          <p className="text-sm font-medium">
            {verb} <span data-testid="suspension-confirm-name">{studioName}</span>?
          </p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {suspended
              ? "Staff can sign in again, public booking and client links work again, and queued reminders and waitlist invitations resume. Nothing was deleted."
              : "Staff lose access to this studio on their next request (other studios are unaffected), public booking and client links stop, and reminders and queued waitlist invitations are held. Nothing is deleted, and Restore brings everything back."}
          </p>
          <label className="flex flex-col gap-1 text-sm">
            <span>Reason (required, recorded with your name and the time)</span>
            <textarea
              name="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              maxLength={1000}
              required
              className="rounded-md border border-neutral-300 bg-transparent p-2 text-sm dark:border-neutral-700"
            />
          </label>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={submit}
              disabled={pending || trimmed.length < 3}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
            >
              {pending ? `${verb === "Suspend" ? "Suspending" : "Restoring"}…` : `${verb} ${studioName}`}
            </button>
            <button
              type="button"
              onClick={cancel}
              disabled={pending}
              className="inline-flex min-h-[44px] items-center justify-center rounded-md border border-neutral-300 px-4 py-2 text-sm dark:border-neutral-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {result && (
        <p role="status" aria-live="polite" data-testid="studio-suspension-result" className="text-sm">
          {result.ok ? OUTCOME_COPY[result.outcome] : result.message}
        </p>
      )}
    </div>
  );
}
