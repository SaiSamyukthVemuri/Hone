"use client";

import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";

export type DefaultMachineUnit = { deviceId: string; displayName: string };
export type SaveDefaultMachine = (unitId: string | null) => Promise<{ ok: true } | { ok: false; error: string }>;

export function StudioDefaultMachineForm({
  units,
  initial,
  initialName = null,
  save,
}: {
  units: ReadonlyArray<DefaultMachineUnit>;
  initial: string | null;
  initialName?: string | null;
  save: SaveDefaultMachine;
}) {
  const selectId = useId();
  const [saved, setSaved] = useState<string | null>(initial);
  const [choice, setChoice] = useState<string>(saved ?? "");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const listed = units.find((u) => u.deviceId === saved);
  const unavailableName = saved !== null && !listed ? (initialName ?? "A machine that is not available") : null;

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

  if (units.length === 0 && saved === null) {
    return (
      <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400" data-testid="studio-default-machine-none">
        No machines are available for new treatments, so there is no default to choose.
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
        {listed ? <>Default: <span className="font-medium">{listed.displayName}</span></>
          : unavailableName ? <>Default: <span className="font-medium">{unavailableName}</span>. It is switched off, so new treatments do not open on it.</>
          : "No default machine chosen."}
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
          className="mt-1 min-h-[44px] w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950"
        >
          <option value="">No default</option>
          {unavailableName !== null && saved !== null ? <option value={saved}>{`${unavailableName} (default, switched off)`}</option> : null}
          {units.map((u) => (
            <option key={u.deviceId} value={u.deviceId}>
              {u.deviceId === saved ? `${u.displayName} (default)` : u.displayName}
            </option>
          ))}
        </select>
      </div>
      <Button type="submit" variant="primary" pending={pending} disabled={choice === (saved ?? "")}>
        Save default
      </Button>
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {notice ? <p role="status" className="text-sm text-neutral-600 dark:text-neutral-400">{notice}</p> : null}
    </form>
  );
}
