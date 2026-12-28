import { legacyAreaSetupRows, legacyPassRows, type LegacyBlock, type LegacyPass, type LegacyReadingGroup, type LegacyReadingRow } from "./legacy-area-shape";

export const EARLIER_READINGS_TITLE = "Earlier readings before the switch";
export const EARLIER_READINGS_UNAVAILABLE = "The earlier readings could not be loaded. Reload the page to try again.";

export type EarlierReadings = {
  block: LegacyBlock;
  passes: ReadonlyArray<LegacyPass & { galvanic_intensity_percent?: number | string | null }>;
};

const present = (v: unknown): boolean => v !== null && v !== undefined && String(v).trim() !== "";
const text = (v: unknown): string => String(v).trim();

export function earlierReadingGroups(r: EarlierReadings): LegacyReadingGroup[] {
  const { block, passes } = r;
  const groups: LegacyReadingGroup[] = [];
  const setup: LegacyReadingRow[] = [...legacyAreaSetupRows(block)];
  if (present(block.minutes_performed)) setup.push({ label: "Minutes", value: text(block.minutes_performed) });
  const probe = present(block.probe_label) ? text(block.probe_label) : [block.probe_type, block.probe_size].filter(present).map(text).join(" · ");
  if (probe) setup.push({ label: "Probe", value: probe });
  if (setup.length > 0) groups.push({ title: "The earlier area", rows: setup });
  passes.forEach((e, i) => {
    const rows: LegacyReadingRow[] = [...legacyPassRows(e, block)];
    if (present(e.galvanic_intensity_percent)) rows.push({ label: "Galvanic intensity", value: `${text(e.galvanic_intensity_percent)}%` });
    if (present(e.hairs_treated)) rows.push({ label: "Hairs treated", value: text(e.hairs_treated) });
    if (present(e.comments)) rows.push({ label: "Notes", value: text(e.comments) });
    if (e.observation_chips && e.observation_chips.length > 0) rows.push({ label: "Observations", value: e.observation_chips.join(", ") });
    const own = e.areas && e.areas.length > 0 ? [...e.areas] : e.area ? [e.area] : [];
    if (own.length > 0) rows.push({ label: "Areas treated", value: own.join(" · ") });
    groups.push({ title: `Pass ${i + 1} of ${passes.length}`, rows: rows.length > 0 ? rows : [{ label: "Readings", value: "None recorded" }] });
  });
  return groups;
}
