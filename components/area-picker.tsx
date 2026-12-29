"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AREA_REGIONS, OTHER_AREA } from "@/lib/constants";
import { isCanonicalTreatmentArea } from "@/lib/sessions/area-validation";
import { CUSTOM_AREA_MAX, canCommitCustomArea } from "@/lib/sessions/area-input";

const PRIMARY_AREA_MAX = CUSTOM_AREA_MAX;
const REGION_AREAS = new Set(AREA_REGIONS.flatMap(({ areas }) => areas));

function isCanonicalArea(value: string): boolean {
  return isCanonicalTreatmentArea(value);
}

// Constraint: the side controls open under the wrapped line that holds their area.
function useLineEnds(regions: string) {
  const root = useRef<HTMLDivElement>(null);
  const [ends, setEnds] = useState("");
  useLayoutEffect(() => {
    const el = root.current;
    if (!regions || !el) return;
    const chips = [...el.querySelectorAll<HTMLElement>("[data-measure-areas] [data-area-choice]")];
    const read = () => {
      const sides = el.querySelectorAll<HTMLElement>("[data-measure-areas] [data-area-side]");
      for (const side of sides) side.style.position = "absolute";
      const tops = chips.map(chip => chip.offsetTop);
      for (const side of sides) side.style.removeProperty("position");
      setEnds(chips.filter((_, i) => tops[i + 1] > tops[i]).map(chip => chip.dataset.areaChoice).join("|"));
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(read);
    for (const chip of chips) watch.observe(chip);
    watch.observe(el);
    return () => watch.disconnect();
  }, [regions]);
  return { root, ends: new Set(ends.split("|")) };
}

function areasOnLine(areas: readonly string[], end: number, ends: ReadonlySet<string>): readonly string[] {
  let start = end;
  while (start > 0 && !ends.has(areas[start - 1])) start--;
  return areas.slice(start, end + 1);
}

export function AreaPicker({
  value,
  onChange,
  idPrefix,
  selectedAreas,
  renderAreaDetails,
  customCommit = "live",
  onCommitCustom,
  customAddLabel = "Add area",
}: {
  value: string;
  onChange: (next: string) => void;
  idPrefix: string;
  selectedAreas?: readonly string[];
  renderAreaDetails?: (area: string) => ReactNode;
  customCommit?: "live" | "explicit";
  onCommitCustom?: (raw: string) => boolean;
  customAddLabel?: string;
}) {
  const explicit = customCommit === "explicit";
  const isCanonical = isCanonicalArea(value);
  const startsAsOther = value.length > 0 && !isCanonical;
  const [otherSelected, setOtherSelected] = useState(startsAsOther);
  const [customValue, setCustomValue] = useState(startsAsOther ? value : "");

  function pickCanonical(area: string) {
    setOtherSelected(false);
    onChange(area);
  }

  function pickOther() {
    if (explicit) {
      setOtherSelected((open) => !open);
      return;
    }
    setOtherSelected(true);
    onChange(customValue);
  }

  function clear() {
    setOtherSelected(false);
    setCustomValue("");
    onChange("");
  }

  function setCustom(next: string) {
    setCustomValue(next);
    if (explicit) return;
    onChange(next);
  }

  function commitCustom() {
    if (!explicit || !onCommitCustom) return;
    if (!canCommitCustomArea(customValue)) return;
    const accepted = onCommitCustom(customValue);
    if (accepted) setCustomValue("");
  }

  const showOtherInput = otherSelected || startsAsOther;
  const canCommit = canCommitCustomArea(customValue);
  const inline = Boolean(renderAreaDetails);
  const measured = inline && selectedAreas?.length
    ? AREA_REGIONS.filter(group => group.areas.some(area => selectedAreas.includes(area))).map(group => group.region)
    : [];
  const { root, ends } = useLineEnds(measured.join("|"));

  const otherChip = (
    <button
      key="custom"
      data-custom-area-toggle=""
      type="button"
      onClick={pickOther}
      aria-pressed={showOtherInput}
      className={
        "rounded-full border px-2.5 py-1 text-xs " +
        (showOtherInput
          ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
          : "border-neutral-300 bg-white text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300")
      }
    >
      {OTHER_AREA}
    </button>
  );

  return (
    <div ref={root} data-regions="" className="flex flex-col gap-2">
      {AREA_REGIONS.map((group, groupIndex) => (
        <div key={group.region} data-region={group.region} data-measure-areas={measured.includes(group.region) || undefined} className="flex flex-col gap-1">
          <span className="text-[10px] uppercase tracking-wider text-neutral-500">
            {group.region}
          </span>
          <div className="flex min-w-0 flex-col gap-1.5">
            <div className="flex flex-wrap gap-1.5">
              {group.areas.map((area, i) => {
                const selected = selectedAreas?.includes(area) ?? (!showOtherInput && value === area);
                const last = i === group.areas.length - 1;
                const endsLine = inline && (last || ends.has(area));
                return [
                  <button
                    key={area}
                    type="button"
                    data-area-choice={area}
                    onClick={() => pickCanonical(area)}
                    disabled={Boolean(selectedAreas && selected)}
                    aria-pressed={selected}
                    className={
                      "rounded-full border px-2.5 py-1 text-xs " +
                      (selected
                        ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                        : "border-neutral-300 bg-white text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300")
                    }
                  >
                    {area}
                  </button>,
                  inline && last && groupIndex === AREA_REGIONS.length - 1 && otherChip,
                  ...(endsLine ? areasOnLine(group.areas, i, ends).map(renderAreaDetails!) : []),
                ];
              }).flat()}
            </div>
          </div>
        </div>
      ))}
      {!inline && (
      <div className="flex flex-wrap items-center gap-1.5">
        {otherChip}
        {!explicit && value && (
          <button
            type="button"
            onClick={clear}
            className="rounded-full border border-dashed border-neutral-300 px-2.5 py-1 text-xs text-neutral-500 hover:border-neutral-500 dark:border-neutral-700"
          >
            Clear
          </button>
        )}
      </div>
      )}
      {showOtherInput &&
        (explicit ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              id={`${idPrefix}-area-custom`}
              data-testid={`${idPrefix}-area-custom`}
              type="text"
              value={customValue}
              onChange={(e) => setCustom(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitCustom();
                }
              }}
              maxLength={PRIMARY_AREA_MAX}
              placeholder="Custom area (e.g. midline glabella)"
              className="min-w-[12rem] flex-1 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
            />
            <button
              type="button"
              data-testid={`${idPrefix}-area-custom-add`}
              onClick={commitCustom}
              disabled={!canCommit}
              className="min-h-[36px] rounded-md bg-neutral-900 px-3 py-2 text-xs font-medium text-white hover:bg-neutral-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white dark:text-neutral-900"
            >
              {customAddLabel}
            </button>
          </div>
        ) : (
          <input
            id={`${idPrefix}-area-custom`}
            type="text"
            value={customValue}
            onChange={(e) => setCustom(e.target.value)}
            maxLength={PRIMARY_AREA_MAX}
            placeholder="Custom area (e.g. midline glabella)"
            className="rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
          />
        ))}
      {renderAreaDetails && selectedAreas?.filter((area) => !REGION_AREAS.has(area)).map(renderAreaDetails)}
    </div>
  );
}
