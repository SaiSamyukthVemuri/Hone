"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { CareShortcutResult } from "./actions";

export type CareShortcutRow = { id: string; label: string; archived: boolean; updatedAt: string };
type Action = (formData: FormData) => Promise<CareShortcutResult>;

const INPUT = "min-h-11 w-full rounded-md border border-neutral-300 bg-white px-3 py-2 text-base outline-hidden focus-visible:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950";
const BUTTON = "min-h-11 rounded-md border border-neutral-300 px-3 py-2 text-sm hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:hover:bg-neutral-900";

function form(fields: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
}

export function CareShortcutsForm({
  rows,
  create,
  rename,
  setArchived,
  reorder,
}: {
  rows: ReadonlyArray<CareShortcutRow>;
  create: Action;
  rename: Action;
  setArchived: Action;
  reorder: Action;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState("");
  const [edits, setEdits] = useState<Record<string, string>>({});
  const active = rows.filter((r) => !r.archived);
  const archived = rows.filter((r) => r.archived);

  function run(action: Action, fd: FormData, after?: () => void) {
    setError(null);
    startTransition(async () => {
      const result = await action(fd).catch((): CareShortcutResult => ({ ok: false, error: "That did not save. Try again." }));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      after?.();
      router.refresh();
    });
  }

  function move(index: number, by: -1 | 1) {
    const ids = active.map((r) => r.id);
    const target = index + by;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    run(reorder, form({ ids: JSON.stringify(ids) }));
  }

  return (
    <div className="flex flex-col gap-6" data-testid="care-shortcuts-form">
      {error && <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p>}

      <ol className="flex flex-col gap-3" aria-label="Active care shortcuts">
        {active.length === 0 && <li className="text-sm text-neutral-500">No shortcuts yet. Add the care you give most often.</li>}
        {active.map((r, i) => {
          const value = edits[r.id] ?? r.label;
          return (
            <li key={r.id} className="flex flex-wrap items-center gap-2" data-testid={`care-shortcut-${r.label}`}>
              <label className="min-w-0 flex-1">
                <span className="sr-only">Shortcut wording</span>
                <input className={INPUT} maxLength={80} value={value} onChange={(e) => setEdits((m) => ({ ...m, [r.id]: e.target.value }))} />
              </label>
              {value !== r.label && (
                <button type="button" className={BUTTON} disabled={pending}
                  onClick={() => run(rename, form({ id: r.id, updated_at: r.updatedAt, label: value }), () => setEdits((m) => { if (m[r.id] !== value) return m; const n = { ...m }; delete n[r.id]; return n; }))}>
                  Save wording
                </button>
              )}
              <button type="button" className={BUTTON} disabled={pending || i === 0} aria-label={`Move ${r.label} up`} onClick={() => move(i, -1)}>↑</button>
              <button type="button" className={BUTTON} disabled={pending || i === active.length - 1} aria-label={`Move ${r.label} down`} onClick={() => move(i, 1)}>↓</button>
              <button type="button" className={BUTTON} disabled={pending} onClick={() => run(setArchived, form({ id: r.id, updated_at: r.updatedAt, archived: "true" }))}>
                Archive
              </button>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-end gap-2">
        <label className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium">New shortcut</span>
          <input className={INPUT} maxLength={80} value={newLabel} placeholder="e.g. Used HydraPlus post treatment" onChange={(e) => setNewLabel(e.target.value)} />
        </label>
        <button type="button" className={BUTTON} disabled={pending || newLabel.trim() === "" || active.length >= 20}
          onClick={() => run(create, form({ label: newLabel }), () => setNewLabel((now) => (now === newLabel ? "" : now)))}>
          Add shortcut
        </button>
      </div>
      <p className="text-xs text-neutral-500">Renaming changes future charts only. Charts already saved keep the wording they were saved with. Archiving hides a shortcut from new charts and keeps it on past ones.</p>

      {archived.length > 0 && (
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-medium">Archived</h3>
          <ul className="flex flex-col gap-2">
            {archived.map((r) => (
              <li key={r.id} className="flex items-center gap-2 text-sm text-neutral-600 dark:text-neutral-400">
                <span className="flex-1">{r.label}</span>
                <button type="button" className={BUTTON} disabled={pending} onClick={() => run(setArchived, form({ id: r.id, updated_at: r.updatedAt, archived: "false" }))}>
                  Restore
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
