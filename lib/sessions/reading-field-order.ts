export type ReadingField =
  | "energyLevel"
  | "unitsOfLye"
  | "galvanicDurationSeconds"
  | "galvanicMa"
  | "thermolysisDurationSeconds"
  | "thermolysisIntensityPercent"
  | "pulseCount"
  | "pulseDelay";

export const MACHINE_READING_ORDER: readonly ReadingField[] = [
  "energyLevel",
  "unitsOfLye",
  "galvanicDurationSeconds",
  "galvanicMa",
  "thermolysisDurationSeconds",
  "thermolysisIntensityPercent",
  "pulseCount",
  "pulseDelay",
] as const;

export const READING_FIELD_LABELS: Readonly<Record<ReadingField, string>> = {
  energyLevel: "Energy level (EL)",
  unitsOfLye: "Units of lye (UL)",
  galvanicDurationSeconds: "Galvanic duration (s)",
  galvanicMa: "Galvanic mA",
  thermolysisDurationSeconds: "Thermolysis duration (s)",
  thermolysisIntensityPercent: "Thermolysis intensity %",
  pulseCount: "Thermolysis pulse count",
  pulseDelay: "Pulse delay",
};

const GALVANIC_FIELDS: ReadonlySet<ReadingField> = new Set([
  "unitsOfLye",
  "galvanicDurationSeconds",
  "galvanicMa",
]);

const THERMOLYSIS_FIELDS: ReadonlySet<ReadingField> = new Set([
  "thermolysisDurationSeconds",
  "thermolysisIntensityPercent",
  "pulseCount",
  "pulseDelay",
]);

export function readingFieldOrder(
  mode: string | null | undefined,
  opts: { omniblend?: boolean } = {},
): ReadingField[] {
  const m = (mode ?? "").trim();
  const wantGalv = m === "galv" || m === "blend";
  const wantThermo = m === "thermo" || m === "blend";
  return MACHINE_READING_ORDER.filter((f) => {
    if (f === "energyLevel") return m !== "galv";
    if (GALVANIC_FIELDS.has(f)) return wantGalv;
    if (THERMOLYSIS_FIELDS.has(f)) {
      if (!wantThermo) return false;
      if (f === "thermolysisDurationSeconds" && opts.omniblend) return false;
      return true;
    }
    return true;
  });
}
