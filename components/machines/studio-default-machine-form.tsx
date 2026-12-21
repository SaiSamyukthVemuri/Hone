"use client";

import { useId, useState, useTransition } from "react";

export type DefaultMachineUnit = { deviceId: string; displayName: string };
export type SaveDefaultMachine = (unitId: string | null) => Promise<{ ok: true } | { ok: false; error: string }>;

export function StudioDefaultMachineForm({
  units,
  initial,
  save,
}: {
  units: ReadonlyArray<DefaultMachineUnit>;
  initial: string | null;
  save: SaveDefaultMachine;
}) {
  const selectId = useId();
  const [saved, setSaved] = useState<string | null>(units.some((u) => u.deviceId === initial) ? initial : null);
  const [choice, setChoice] = useState<string>(saved ?? "");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const savedName = units.find((u) => u.deviceId === saved)?.displayName ?? null;

  function submit() {
    const next = choice === "" ? null : choice;
    setError(null);
    setNotice(null);
    start(async () => {
      const res = await save(next);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      setSaved(next);
      setNotice(next ? "Default machine saved." : "Default machine cleared.");
    });
  }

  if (units.length === 0) {
    return (
      <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400" data-testid="studio-default-machine-none">
        No machines are registered yet, so there is no default to choose.
      </p>
    );
  }

  return (
    <form
      className="mt-3 space-y-3"
      data-testid="studio-default-machine-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <p className="text-sm" data-testid="studio-default-machine-current">
        {savedName ? <>Default: <span className="font-medium">{savedName}</span></> : "No default machine chosen."}
      </p>
      <div>
        <label htmlFor={selectId} className="block text-sm font-medium">
          Default machine for new treatments
        </label>
        <select
          id={selectId}
          data-testid="studio-default-machine-select"
          value={choice}
          disabled={pending}
          onChange={(e) => setChoice(e.target.value)}
          className="mt-1 w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">No default</option>
          {units.map((u) => (
            <option key={u.deviceId} value={u.deviceId}>
              {u.deviceId === saved ? `${u.displayName} (default)` : u.displayName}
            </option>
          ))}
        </select>
      </div>
      <button
        type="submit"
        disabled={pending || choice === (saved ?? "")}
        className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-neutral-100 dark:text-neutral-900"
      >
        Save default
      </button>
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {notice ? <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">{notice}</p> : null}
    </form>
  );
}
