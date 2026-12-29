"use client";

import { useState } from "react";
import { ADDITIONAL_FINDINGS, isChipSelected, normalizeChips, toggleFindingChip } from "@/lib/observation-chips";
import { CUSTOM_MAX_LENGTH, CUSTOM_PREFIX, customFinding, FINDING_ROWS } from "@/lib/sessions/finding-options";
import { CHIP_BASE, CHIP_OFF, CHIP_ON } from "@/lib/sessions/charting-input-styles";

type Props = {
  chips: readonly string[];
  onChange: (chips: string[]) => void;
  isNewView: boolean;
};

export function FindingPicker({ chips, onChange, isNewView }: Props) {
  const [text, setText] = useState("");
  const value = customFinding(text);
  const preset = normalizeChips([text])[0];
  const duplicate = value && isChipSelected(chips, value);
  const error = !text.trim() ? null
    : !value ? "Enter a short, single-line finding."
    : preset ? "Choose the existing finding above."
    : duplicate ? "Already selected." : null;

  function add() {
    if (!value || error) return;
    onChange([...chips, value]);
    setText("");
  }

  function button(c: string, label: string) {
    const selected = isChipSelected(chips, c);
    const custom = c.startsWith(CUSTOM_PREFIX);
    return (
      <button
        key={c}
        type="button"
        data-testid={custom ? "custom-finding" : `obs-chip-${c}`}
        aria-pressed={selected}
        onClick={() => onChange(toggleFindingChip(chips, c))}
        className={`${CHIP_BASE} min-w-11 max-w-full [overflow-wrap:anywhere] ${selected ? CHIP_ON : CHIP_OFF}`}
      >
        {custom || isNewView ? label : selected ? c : `+ ${c}`}
      </button>
    );
  }

  return (
    <div data-finding-groups="" className="flex flex-col gap-3">
      {FINDING_ROWS.map(row => (
        <div key={row.key} role="group" aria-label={row.label} data-testid={`obs-group-${row.key}`} data-finding-row={row.key} className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">{row.label}</span>
          <div className="flex flex-wrap gap-2">
            {row.choices.map(([label, stored]) => button(stored, label))}
          </div>
        </div>
      ))}
      <details open={!isNewView || ADDITIONAL_FINDINGS.some(c => isChipSelected(chips, c))}>
        <summary className="w-fit cursor-pointer py-3 text-sm text-fg-muted">More observations</summary>
        <div data-finding-row="additional">
          <span className="sr-only">Additional findings</span>
          <div className="flex flex-wrap gap-2">{ADDITIONAL_FINDINGS.map(c => button(c, c))}</div>
        </div>
      </details>
      <div data-finding-row="custom" role="group" aria-label="Custom findings" className="flex flex-col gap-1.5">
        <span className="text-sm font-medium">Custom</span>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {chips.filter(c => c.startsWith(CUSTOM_PREFIX)).map(c => button(c, c.slice(CUSTOM_PREFIX.length)))}
          <input
            aria-label="Custom finding"
            autoComplete="off"
            className="min-h-11 w-52 min-w-0 max-w-full rounded-lg border border-line-strong bg-surface px-3 text-base text-fg"
            maxLength={CUSTOM_MAX_LENGTH}
            value={text}
            placeholder="Add a finding"
            onChange={event => setText(event.target.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                add();
              }
            }}
          />
          <button type="button" disabled={!value || !!error} onClick={add} className={`${CHIP_BASE} ${CHIP_OFF} min-w-11 disabled:opacity-50`}>
            + Add
          </button>
          {error && <span role="alert" className="w-full text-sm text-fg-muted">{error}</span>}
        </div>
      </div>
    </div>
  );
}
