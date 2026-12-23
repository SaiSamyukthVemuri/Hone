"use client";

import { useState } from "react";
import {
  PROBE_BRANDS,
  findProbeOptionByKey,
  getMaterialsForBrand,
  getProbeOptionsFor,
  type ProbeBrand,
  type ProbeMaterial,
} from "@/lib/probes";
import { CHIP_BASE, CHIP_OFF, CHIP_ON } from "@/lib/sessions/charting-input-styles";
import { CONTROL_COMPACT_FINE_POINTER, CONTROL_MIN_TOUCH, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { useChartingView } from "@/components/charting-view-context";

const PROBE_ACTION = cx(
  CONTROL_MIN_TOUCH,
  CONTROL_COMPACT_FINE_POINTER,
  TEXT_LINK_FEEDBACK,
  "px-1 text-xs text-neutral-600 underline dark:text-neutral-400",
);

export function ProbePicker({
  value,
  onChange,
  onReselect,
}: {
  value: string;
  onChange: (key: string) => void;
  onReselect?: () => void;
}) {
  const newView = useChartingView() === "new";
  const selected = findProbeOptionByKey(value);

  const [editing, setEditing] = useState(!selected);
  const [brand, setBrand] = useState<ProbeBrand | "">(selected?.brand ?? "");
  const [material, setMaterial] = useState<ProbeMaterial | "">(selected?.material ?? "");

  if (selected && !editing) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md border border-neutral-300 bg-neutral-50 px-3 py-1.5 text-sm dark:border-neutral-700 dark:bg-neutral-900">
          {selected.displayLabel}
        </span>
        <span className="flex flex-wrap items-center gap-1">
          {onReselect && (
            <button
              type="button"
              data-testid="probe-reselect"
              onClick={onReselect}
              className={PROBE_ACTION}
            >
              Reselect this probe
            </button>
          )}
          <button
            type="button"
            data-testid="probe-change"
            onClick={() => {
              setBrand(selected.brand);
              setMaterial(selected.material);
              setEditing(true);
            }}
            className={PROBE_ACTION}
          >
            Change
          </button>
          <button
            type="button"
            data-testid="probe-clear"
            onClick={() => {
              onChange("");
              setBrand("");
              setMaterial("");
              setEditing(true);
            }}
            className={PROBE_ACTION}
          >
            Clear
          </button>
        </span>
      </div>
    );
  }

  const materials = brand ? getMaterialsForBrand(brand) : [];
  const options = brand && material ? getProbeOptionsFor(brand, material) : [];

  return (
    <div className="flex flex-col gap-3 rounded-md border border-neutral-200 p-3 dark:border-neutral-800">
      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Brand
        </span>
        <div className="flex flex-wrap gap-1.5">
          {PROBE_BRANDS.map((b) => (
            <button
              key={b}
              type="button"
              aria-pressed={brand === b}
              onClick={() => {
                setBrand(b);
                setMaterial("");
              }}
              className={`${CHIP_BASE} ${brand === b ? CHIP_ON : CHIP_OFF}`}
            >
              {b}
            </button>
          ))}
        </div>
      </div>

      {brand && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Material
          </span>
          <div className="flex flex-wrap gap-1.5">
            {materials.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={material === m}
                onClick={() => setMaterial(m)}
                className={`${CHIP_BASE} ${material === m ? CHIP_ON : CHIP_OFF}`}
              >
                {m}
              </button>
            ))}
          </div>
        </div>
      )}

      {newView && !(brand && material) && (
        <p data-probe-next="">
          <span>{brand ? "Size" : "Material and size"}</span>
          <span>{brand ? "Choose a material first" : "Choose a brand first"}</span>
        </p>
      )}

      {brand && material && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            {newView ? "Size" : "Probe"}
          </span>
          <div className="flex flex-wrap gap-1.5">
            {options.map((o) => (
              <button
                key={o.key}
                type="button"
                aria-pressed={value === o.key}
                onClick={() => {
                  onChange(o.key);
                  setEditing(false);
                }}
                className={`${CHIP_BASE} ${value === o.key ? CHIP_ON : CHIP_OFF}`}
              >
                {o.label}
              </button>
            ))}
          </div>
        </div>
      )}

      {selected && (
        <button
          type="button"
          onClick={() => setEditing(false)}
          className="self-start text-xs text-neutral-500 underline hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          Done
        </button>
      )}
    </div>
  );
}
