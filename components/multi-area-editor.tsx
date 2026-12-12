"use client";

import { useState } from "react";
import { useChartingView } from "@/components/charting-view-context";
import { AreaPicker } from "@/components/area-picker";
import { commitAreaToSet } from "@/lib/sessions/area-input";
import {
  LATERALITY_VALUES,
  LATERALITY_LABELS,
  formatAreaLabel,
  type BlockArea,
  type Laterality,
} from "@/lib/sessions/block-areas";

export function MultiAreaEditor({
  value,
  onChange,
  idPrefix,
}: {
  value: BlockArea[];
  onChange: (areas: BlockArea[]) => void;
  idPrefix: string;
}) {
  const newView = useChartingView() === "new";
  const [pending, setPending] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  function addArea(next: string) {
    setPending("");
    setNotice(null);
    const result = commitAreaToSet(value, next);
    if (result.status === "added") onChange([...result.value]);
  }

  function commitCustomArea(raw: string): boolean {
    const result = commitAreaToSet(value, raw);
    if (result.status === "blank") {
      setNotice(null);
      return false;
    }
    if (result.status === "duplicate") {
      setNotice(`“${result.area}” is already in this settings block.`);
      return true;
    }
    setNotice(null);
    onChange([...result.value]);
    return true;
  }

  function setLaterality(index: number, lat: Laterality) {
    setNotice(null);
    onChange(value.map((a, i) => (i === index ? { ...a, laterality: lat } : a)));
  }

  function remove(index: number) {
    setNotice(null);
    onChange(value.filter((_, i) => i !== index));
  }

  function applyToAll(lat: Laterality) {
    setNotice(null);
    onChange(value.map((a) => ({ ...a, laterality: lat })));
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">Areas treated with these settings</span>
        <p className="text-xs text-neutral-500">
          Select every area treated using this settings setup. Add another
          settings block only when the treatment settings change.
        </p>
      </div>

      {value.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="selected-areas">
          {value.map((a, i) => (
            <li
              key={`${a.area}-${i}`}
              data-testid={`area-row-${a.area}`}
              className="flex flex-col gap-2 rounded-md border border-neutral-200 p-2.5 dark:border-neutral-800"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">{formatAreaLabel(a)}</span>
                <button
                  type="button"
                  onClick={() => remove(i)}
                  aria-label={`Remove ${a.area}`}
                  className="min-h-[36px] rounded-md px-2 text-sm text-neutral-500 hover:text-red-600 dark:hover:text-red-400"
                >
                  Remove
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {LATERALITY_VALUES.map((lat) => {
                  const selected = a.laterality === lat;
                  return (
                    <button
                      key={lat}
                      type="button"
                      data-testid={`laterality-${a.area}-${lat}`}
                      aria-pressed={selected}
                      onClick={() => setLaterality(i, lat)}
                      className={
                        "min-h-[36px] rounded-full border px-3 py-1.5 text-xs " +
                        (selected
                          ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                          : "border-neutral-300 bg-white text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300")
                      }
                    >
                      {LATERALITY_LABELS[lat]}
                    </button>
                  );
                })}
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-md border border-dashed border-neutral-300 px-3 py-3 text-xs text-neutral-500 dark:border-neutral-700">
          No areas selected yet. Choose from the body regions below.
        </p>
      )}

      {value.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-neutral-500">Apply this side to all:</span>
          {LATERALITY_VALUES.map((lat) => (
            <button
              key={lat}
              type="button"
              data-testid={`apply-all-${lat}`}
              onClick={() => applyToAll(lat)}
              className="min-h-[36px] rounded-full border border-neutral-300 px-3 py-1.5 text-xs text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-300"
            >
              {LATERALITY_LABELS[lat]}
            </button>
          ))}
        </div>
      )}

      <div className="flex flex-col gap-1.5 border-t border-neutral-100 pt-3 dark:border-neutral-900">
        <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Add an area
        </span>
        <AreaPicker
          value={pending}
          selectedAreas={newView ? value.map(a => a.area) : undefined}
          onChange={addArea}
          idPrefix={`${idPrefix}-add`}
          customCommit="explicit"
          onCommitCustom={commitCustomArea}
          customAddLabel="Add area"
        />
        {notice && (
          <p
            role="status"
            data-testid={`${idPrefix}-add-area-notice`}
            className="text-xs text-neutral-600 dark:text-neutral-400"
          >
            {notice}
          </p>
        )}
      </div>
    </div>
  );
}
