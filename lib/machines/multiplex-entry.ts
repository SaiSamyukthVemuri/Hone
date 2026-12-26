import { XCELL_PUR_PROFILE_ID } from "./xcell-pur";

export type MultiplexEntryField = { stageKey: string | null; key: string; label: string };

export const MULTIPLEX_ENTRY_ROWS: readonly (readonly MultiplexEntryField[])[] = [
  [
    { stageKey: "slow_thermolysis", key: "slow_thermolysis_duration", label: "Slow time (s)" },
    { stageKey: "slow_thermolysis", key: "slow_thermolysis_intensity", label: "Slow intensity (%)" },
    { stageKey: "snap", key: "snap_duration", label: "Flash time (s)" },
    { stageKey: "snap", key: "snap_intensity", label: "Flash intensity (%)" },
  ],
  [
    { stageKey: "snap", key: "snap_count", label: "Pulses" },
    { stageKey: "snap", key: "snap_interval", label: "Pulse interval (s)" },
    { stageKey: null, key: "displayed_el", label: "Energy level (EL)" },
  ],
];

export function isMultiplexEntry(profileId: string, modeKey: string): boolean {
  return profileId === XCELL_PUR_PROFILE_ID && modeKey === "multiplex";
}

export function multiplexEntryField(field: { stageKey: string | null; key: string }): { label: string; row: number } | null {
  for (const [row, fields] of MULTIPLEX_ENTRY_ROWS.entries()) {
    const hit = fields.find((f) => f.stageKey === field.stageKey && f.key === field.key);
    if (hit) return { label: hit.label, row: row + 1 };
  }
  return null;
}
