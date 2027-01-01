"use client";

import { useState, useTransition } from "react";
import { PERFORMER_INPUT_ID } from "@/lib/record-keeping/detail-gaps";
import type { PerformerOption } from "@/lib/sessions/performer-options";
import { actionFailureMessage, isActionFailure, type ActionResult, type DataResult } from "@/lib/actions/action-result";

type Props = {
  sessionId: string;
  clientId: string;
  practitioners: PerformerOption[];
  initialPerformerId: string | null;
  storedPerformerId: string | null;
  performerName?: string | null;
  recordedByName?: string | null;
  startEditing?: boolean;
  updatePerformerAction: (formData: FormData) => Promise<ActionResult>;
};

export function SessionPerformerLine({
  sessionId,
  clientId,
  practitioners,
  initialPerformerId,
  storedPerformerId,
  performerName: initialPerformerName = null,
  recordedByName = null,
  startEditing = false,
  updatePerformerAction,
}: Props) {
  const [performerId, setPerformerId] = useState(initialPerformerId ?? "");
  const [base, setBase] = useState(storedPerformerId ?? "");
  const [editing, setEditing] = useState(startEditing);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
    "idle",
  );
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  const current = practitioners.find((p) => p.id === performerId);
  const performerName = current
    ? current.display_name?.trim() || current.email
    : performerId && performerId === initialPerformerId
      ? initialPerformerName
      : null;

  function handlePerformerChange(next: string) {
    setPerformerId(next);
    setState("saving");
    setError(null);

    const fd = new FormData();
    fd.set("session_id", sessionId);
    fd.set("client_id", clientId);
    fd.set("performer_id", next);
    fd.set("expected_performer_id", base);

    startTransition(async () => {
      try {
        const result = await updatePerformerAction(fd);
        if (isActionFailure(result)) {
          setState("error");
          setError(result.error);
          return;
        }
        setBase(next);
        setState("saved");
        setEditing(false);
        setTimeout(() => setState("idle"), 1500);
      } catch (err) {
        setState("error");
        setError(actionFailureMessage(err, "Could not save who performed this session. Check your connection and try again."));
      }
    });
  }

  if (!editing) {
    return (
      <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-neutral-500">
        <span>
          Performed by{" "}
          <span className="text-neutral-700 dark:text-neutral-300">
            {performerName ?? "not set"}
          </span>
          {recordedByName && ` · recorded by ${recordedByName}`}
        </span>
        <button
          type="button"
          onClick={() => setEditing(true)}
          className="text-xs text-neutral-500 underline hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          Edit
        </button>
        {state === "saved" && (
          <span className="text-xs text-green-600 dark:text-green-400">
            Saved
          </span>
        )}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label htmlFor={PERFORMER_INPUT_ID} className="text-neutral-500">
        Performed by
      </label>
      <select
        id={PERFORMER_INPUT_ID}
        value={performerId}
        onChange={(e) => handlePerformerChange(e.target.value)}
        disabled={state === "saving"}
        className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100"
      >
        <option value="">Select practitioner</option>
        {practitioners.map((p) => (
          <option key={p.id} value={p.id}>
            {p.display_name?.trim() ? p.display_name : p.email}
          </option>
        ))}
      </select>
      <button
        type="button"
        onClick={() => setEditing(false)}
        disabled={state === "saving"}
        className="text-xs text-neutral-500 underline hover:text-neutral-900 disabled:opacity-50 dark:hover:text-neutral-100"
      >
        Cancel
      </button>
      {state === "saving" && (
        <span className="text-xs text-neutral-500">Saving…</span>
      )}
      {state === "error" && error && (
        <span className="text-xs text-red-600 dark:text-red-400">{error}</span>
      )}
    </div>
  );
}
