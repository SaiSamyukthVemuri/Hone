export const LEGACY_BLOCK_READING_TEXT_COLUMNS = ["apilus_modality"] as const;
export const LEGACY_BLOCK_READING_NUMBER_COLUMNS = ["energy_level"] as const;
export const LEGACY_ENTRY_READING_COLUMNS = [
  "intensity",
  "duration_seconds",
  "galvanic_intensity_percent",
  "thermolysis_intensity_percent",
  "thermolysis_duration_seconds",
  "galvanic_ma",
  "galvanic_duration_seconds",
  "units_of_lye",
  "energy_level",
  "apilus_modality",
] as const;

type Row = Record<string, unknown> | null | undefined;

const present = (v: unknown): boolean => (typeof v === "string" ? v.trim() !== "" : v !== null && v !== undefined);

export function blockHoldsLegacyReadings(block: Row, entries: ReadonlyArray<Row>): boolean {
  if (block && [...LEGACY_BLOCK_READING_TEXT_COLUMNS, ...LEGACY_BLOCK_READING_NUMBER_COLUMNS].some((k) => present(block[k]))) return true;
  return entries.some((e) => !!e && (e.deleted_at === null || e.deleted_at === undefined) && LEGACY_ENTRY_READING_COLUMNS.some((k) => present(e[k])));
}
