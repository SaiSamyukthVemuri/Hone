"use client";

import { SectionLabel } from "@/components/ui/section-label";

export type ScopeSelectable = { id: string; display_name: string };
export type ScopeDirectoryEntry = { display_name: string; active: boolean };
export type ScopeDirectory = Record<string, ScopeDirectoryEntry>;

export type ViewScope =
  | { kind: "studio" }
  | { kind: "practitioner"; practitionerId: string };

export function scopeRowLabel(
  practitionerId: string | null,
  directory: ScopeDirectory,
): string {
  if (!practitionerId) return "All practitioners";
  const entry = directory[practitionerId];
  if (!entry) return "A former practitioner";
  return entry.active
    ? `Only ${entry.display_name}`
    : `Only ${entry.display_name}, inactive`;
}

export function ScopeField({
  value,
  onChange,
  selectable,
  directory,
  disabled,
}: {
  value: string;
  onChange: (v: string) => void;
  selectable: ReadonlyArray<ScopeSelectable>;
  directory: ScopeDirectory;
  disabled?: boolean;
}) {
  const showExtra = value !== "" && !selectable.some((p) => p.id === value);
  const extraLabel = directory[value]?.display_name ?? "Former practitioner";

  return (
    <label className="flex flex-col gap-1.5">
      <SectionLabel>
        Applies to
      </SectionLabel>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-label="Applies to"
        className="rounded-md border border-neutral-300 bg-white px-2 py-1.5 text-sm disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950"
      >
        <option value="">All practitioners</option>
        {selectable.map((p) => (
          <option key={p.id} value={p.id}>
            Only {p.display_name}
          </option>
        ))}
        {showExtra && (
          <option value={value}>Only {extraLabel}, inactive</option>
        )}
      </select>
    </label>
  );
}
