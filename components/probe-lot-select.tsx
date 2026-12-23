"use client";

import Link from "next/link";
import { useId, useMemo, useRef, useState } from "react";
import {
  filterProbeLotOptions,
  isCurrentStock,
  probeLotOptionLabel,
  PROBE_LOT_LABEL_DELIMITER,
  type ProbeLotOption,
} from "@/lib/record-keeping/probe-lot-inventory";

type Props = {
  value: string;
  selectedInventoryItemId: string | null;
  options: ReadonlyArray<ProbeLotOption>;
  onSelectInventory: (option: ProbeLotOption) => void;
  onManualChange: (value: string) => void;
  inventoryHref: string;
  placeholder?: string;
  inputId?: string;
};

export function ProbeLotSelect({
  value,
  selectedInventoryItemId,
  options,
  onSelectInventory,
  onManualChange,
  inventoryHref,
  placeholder = "e.g. 460941",
  inputId,
}: Props) {
  const [listMode, setListMode] = useState<"closed" | "browse" | "search">("closed");
  const inputRef = useRef<HTMLInputElement>(null);
  const open = listMode !== "closed";
  const listId = useId();
  const active = useMemo(() => options.filter(isCurrentStock), [options]);
  const hasActiveInventory = active.length > 0;
  const isManual = selectedInventoryItemId == null && value.trim() !== "";

  const results = useMemo(() => {
    const q = listMode === "search" ? value.trim() : "";
    const base = q ? options : active;
    return filterProbeLotOptions(base, q).slice(0, 50);
  }, [listMode, value, options, active]);

  return (
    <div className="flex flex-col gap-1">
      <div
        className="relative"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setListMode("closed");
        }}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.stopPropagation();
            inputRef.current?.focus();
            setListMode("closed");
          }
        }}
      >
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-label="Probe lot/batch number"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          autoComplete="off"
          data-testid="probe-lot-input"
          value={value}
          onChange={(e) => {
            onManualChange(e.target.value);
            setListMode("search");
          }}
          onFocus={() => setListMode("browse")}
          onClick={() => { if (!open) setListMode("browse"); }}
          placeholder={placeholder}
          maxLength={120}
          className="w-full min-h-[2.75rem] max-w-[20rem] rounded-md border border-neutral-300 bg-white px-3 py-2.5 text-base outline-none focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950"
        />
        {open && (
          <ul
            id={listId}
            role="listbox"
            data-testid="probe-lot-options"
            className="absolute z-20 mt-1 max-h-72 w-full max-w-[20rem] overflow-auto rounded-md border border-neutral-200 bg-white py-1 shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
          >
            {results.length === 0 ? (
              <li className="px-3 py-2 text-sm text-neutral-500">
                {hasActiveInventory
                  ? "No probe lots match. Keep typing to enter it manually."
                  : "No active inventory lot for this probe. Type the lot/batch manually, or add it to your inventory."}
              </li>
            ) : (
              results.map((o) => (
                <li
                  key={o.id}
                  role="option"
                  aria-selected={selectedInventoryItemId === o.id}
                >
                  <button
                    type="button"
                    data-testid={`probe-lot-option-${o.id}`}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => {
                      onSelectInventory(o);
                      inputRef.current?.focus();
                      setListMode("closed");
                    }}
                    className="flex w-full min-h-[2.75rem] flex-col items-start gap-0.5 px-3 py-2 text-left hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <span className="flex items-center gap-2 text-sm font-medium">
                      {o.lotNumber}
                      {o.isExpired && (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                          Expired
                        </span>
                      )}
                      {o.isUsedUp && !o.isDiscarded && (
                        <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
                          Used up
                        </span>
                      )}
                      {o.isDiscarded && (
                        <span className="rounded-full bg-neutral-200 px-2 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300">
                          Discarded
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-neutral-500">
                      {probeLotOptionLabel(o)
                        .replace(`${o.lotNumber}${PROBE_LOT_LABEL_DELIMITER}`, "")
                        .replace(`${o.lotNumber} · `, "")}
                    </span>
                  </button>
                </li>
              ))
            )}
          </ul>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-500">
        {selectedInventoryItemId != null && (
          <span
            data-testid="probe-lot-linked"
            className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
          >
            Inventory linked
          </span>
        )}
        {isManual && (
          <span
            data-testid="probe-lot-manual"
            className="rounded-full bg-neutral-100 px-2 py-0.5 text-[11px] font-medium text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
          >
            Manual entry, not linked to inventory
          </span>
        )}
        <Link
          href={inventoryHref}
          className="underline hover:text-neutral-900 dark:hover:text-neutral-100"
        >
          Manage probe inventory
        </Link>
      </div>
    </div>
  );
}
