"use client";

import { displayArea } from "@/lib/sessions/display-area";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useChartingView } from "@/components/charting-view-context";
import { ContentSwap } from "@/components/motion/content-swap";
import { AreaPicker } from "@/components/area-picker";
import { FOCUS_RING, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { commitAreaToSet } from "@/lib/sessions/area-input";
import {
  LATERALITY_VALUES,
  LATERALITY_LABELS,
  formatAreaLabel,
  type BlockArea,
  type Laterality,
} from "@/lib/sessions/block-areas";

const SIDE_ORDER: ReadonlyArray<Laterality> = ["left", "midline", "right", "bilateral", "not_applicable"];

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
  const headingId = useId();
  const root = useRef<HTMLDivElement>(null);
  const focusArea = useRef<string | null>(null);

  useLayoutEffect(() => {
    const area = focusArea.current;
    if (!root.current || area == null) return;
    focusArea.current = null;
    if (value.some(item => item.area === area)) {
      const sides = root.current.querySelectorAll<HTMLElement>("[data-area-side]");
      const row = [...sides].find(el => el.dataset.areaSide === area);
      row?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.focus();
    } else {
      const choices = root.current.querySelectorAll<HTMLButtonElement>("[data-area-choice]");
      const chip = [...choices].find(button => button.dataset.areaChoice === area);
      (chip ?? root.current.querySelector<HTMLButtonElement>('[data-custom-area-toggle]'))?.focus();
    }
  }, [value]);

  function addArea(next: string) {
    setPending("");
    setNotice(null);
    const result = commitAreaToSet(value, next);
    if (result.status === "added") {
      if (newView && document.activeElement?.getAttribute("data-area-choice") === next) focusArea.current = next;
      onChange([...result.value]);
    }
  }

  function commitCustomArea(raw: string): boolean {
    const result = commitAreaToSet(value, raw);
    if (result.status === "blank") {
      setNotice(null);
      return false;
    }
    if (result.status === "duplicate") {
      setNotice(`“${displayArea(result.area)}” is already in this settings block.`);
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

  function sideRow(a: BlockArea, i: number) {
    const name = displayArea(a.area);
    return (
      <ContentSwap key={`side-${a.area}`} reveal data-area-side={a.area} data-testid={`area-row-${a.area}`}>
        <span className="min-w-0 break-words text-sm font-medium">{name}</span>
        <div role="group" aria-label={`Side for ${name}`} data-side-options="">
          {SIDE_ORDER.map((lat) => (
            <button
              key={lat}
              type="button"
              data-testid={`laterality-${a.area}-${lat}`}
              aria-pressed={a.laterality === lat}
              data-side-none={lat === "not_applicable" ? "" : undefined}
              onClick={() => setLaterality(i, lat)}
              className={cx("text-xs font-medium", FOCUS_RING)}
            >
              {LATERALITY_LABELS[lat]}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={event => {
            if (event.currentTarget === document.activeElement) focusArea.current = a.area;
            remove(i);
          }}
          aria-label={`Remove ${name}`}
          className={cx("text-xs text-fg-muted", TEXT_LINK_FEEDBACK)}
        >
          Remove
        </button>
      </ContentSwap>
    );
  }

  function areaRow(a: BlockArea, i: number) {
    return (
      <li
        key={`${a.area}-${i}`}
        data-testid={`area-row-${a.area}`}
        className="flex flex-col gap-2 rounded-md border border-neutral-200 p-2.5 dark:border-neutral-800"
      >
        <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
          <span className="break-words text-sm font-medium">{formatAreaLabel(a)}</span>
          <button
            type="button"
            onClick={() => remove(i)}
            aria-label={`Remove ${displayArea(a.area)}`}
            className="min-h-[36px] rounded-md px-2 text-sm text-neutral-500 hover:text-red-600 dark:hover:text-red-400"
          >
            Remove
          </button>
        </div>
        <div role="group" aria-label={`Side for ${displayArea(a.area)}`} className="flex flex-wrap gap-1.5">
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
    );
  }

  function areaDetails(area: string) {
    const index = value.findIndex((selected) => selected.area === area);
    return index === -1 ? null : sideRow(value[index], index);
  }

  return (
    <div
      ref={root}
      role={newView ? "group" : undefined}
      aria-labelledby={newView ? headingId : undefined}
      data-testid={value.length > 0 ? "selected-areas" : undefined}
      className={newView ? "flex min-w-0 flex-col gap-2" : "flex flex-col gap-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-800"}
    >
      {newView ? (
        <span key="name" id={headingId} className="sr-only">Areas treated with these settings</span>
      ) : (
        <div key="heading" className="flex flex-col gap-0.5">
          <span className="text-sm font-medium">Areas treated with these settings</span>
          <p className="text-xs text-neutral-500">
            Select every area treated using this settings setup. Add another
            settings block only when the treatment settings change.
          </p>
        </div>
      )}

      {newView ? null : value.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {value.map(areaRow)}
        </ul>
      ) : (
        <p className="rounded-md border border-dashed border-neutral-300 px-3 py-3 text-xs text-neutral-500 dark:border-neutral-700">
          No areas selected yet. Choose from the body regions below.
        </p>
      )}

      {!newView && value.length > 1 && (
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

      <div id={`${idPrefix}-add`} className="flex flex-col gap-1.5 border-t border-neutral-100 pt-3 dark:border-neutral-900">
        <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Add an area
        </span>
        <AreaPicker
          value={pending}
          selectedAreas={newView ? value.map((area) => area.area) : undefined}
          renderAreaDetails={newView ? areaDetails : undefined}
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

      {newView && value.length > 1 && (
        <div data-area-side="">
          <span className="text-xs text-fg-muted">Apply this side to all:</span>
          <div role="group" aria-label="Side for all areas" data-side-options="">
            {SIDE_ORDER.map((lat) => (
              <button key={lat} type="button" data-testid={`apply-all-${lat}`} onClick={() => applyToAll(lat)} className={cx("text-xs font-medium", FOCUS_RING)}>
                {LATERALITY_LABELS[lat]}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
