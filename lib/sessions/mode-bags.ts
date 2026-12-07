export const MODE_READING_KEYS = [
  "apilusModality",
  "energyLevel",
  "thermolysisIntensityPercent",
  "thermolysisDurationSeconds",
  "galvanicMa",
  "galvanicDurationSeconds",
  "unitsOfLye",
  "pulseCount",
  "pulseDelay",
] as const;
export type ModeReadingKey = (typeof MODE_READING_KEYS)[number];
export type ModeReadings = Record<ModeReadingKey, string>;

export type PulseTouched = { count: boolean; delay: boolean };
export const NO_PULSE_TOUCHED: PulseTouched = { count: false, delay: false };

export function pulseTouchedFromRecord(entry: { pulse_count?: number | null; pulse_delay_seconds?: number | null } | null | undefined): PulseTouched {
  return { count: entry?.pulse_count != null, delay: entry?.pulse_delay_seconds != null };
}
export function mergeTouched(a: PulseTouched, b: PulseTouched): PulseTouched {
  return { count: a.count || b.count, delay: a.delay || b.delay };
}

export type ModeBag = { readings: ModeReadings; pulseTouched: PulseTouched };
export type ModeBags = Record<string, ModeBag>;

export const PULSE_UNTOUCHED_DEFAULTS = { pulseCount: "1", pulseDelay: "0.5" } as const;

export function emptyReadings(): ModeReadings {
  return {
    apilusModality: "",
    energyLevel: "",
    thermolysisIntensityPercent: "",
    thermolysisDurationSeconds: "",
    galvanicMa: "",
    galvanicDurationSeconds: "",
    unitsOfLye: "",
    pulseCount: PULSE_UNTOUCHED_DEFAULTS.pulseCount,
    pulseDelay: PULSE_UNTOUCHED_DEFAULTS.pulseDelay,
  };
}

export function readingsOf(draft: Record<string, unknown>): ModeReadings {
  const out = emptyReadings();
  for (const k of MODE_READING_KEYS) {
    const v = draft[k];
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

export function bagHoldsValue(bag: ModeBag | undefined): boolean {
  if (!bag) return false;
  if (bag.pulseTouched.count || bag.pulseTouched.delay) return true;
  return MODE_READING_KEYS.some((k) => {
    if (k === "pulseCount" || k === "pulseDelay") return false;
    return bag.readings[k].trim() !== "";
  });
}

export function hiddenModesWithValues(bags: ModeBags, shown: string): string[] {
  return Object.keys(bags).filter((m) => m !== shown && bagHoldsValue(bags[m]));
}

export function switchMode<D extends Record<string, unknown>>(
  s: { draft: D; bags: ModeBags; pulseTouched: PulseTouched },
  to: string,
): { draft: D; bags: ModeBags; pulseTouched: PulseTouched } {
  const from = String(s.draft.mode ?? "");
  if (from === to) return s;
  const bags: ModeBags = { ...s.bags };
  bags[from] = { readings: readingsOf(s.draft), pulseTouched: s.pulseTouched };
  const incoming = bags[to];
  const readings = incoming?.readings ?? emptyReadings();
  return { draft: { ...s.draft, mode: to, ...readings }, bags, pulseTouched: incoming?.pulseTouched ?? NO_PULSE_TOUCHED };
}

export function pulseRecordable(mode: string, t: PulseTouched): { count: boolean; delay: boolean } {
  const has = mode === "thermo" || mode === "blend";
  return { count: has && t.count, delay: has && t.delay };
}

const MODE_NAMES: Record<string, string> = { thermo: "Thermolysis", blend: "Blend", galv: "Galvanic" };
export function hiddenBagsNotice(modes: string[]): string | null {
  const names = modes.map((m) => MODE_NAMES[m]).filter((n): n is string => typeof n === "string");
  const parts: string[] = [];
  if (names.length > 0) parts.push(`${names.join(" and ")} readings ${names.length > 1 ? "are" : "is"} kept in this draft and will not be saved.`);
  if (modes.includes("")) parts.push("Readings entered before a mode was chosen are kept in this draft and will not be saved.");
  return parts.length > 0 ? parts.join(" ") : null;
}

export function pulseTouchedDiffersFromRecord(t: PulseTouched, entry: Parameters<typeof pulseTouchedFromRecord>[0]): boolean {
  const base = pulseTouchedFromRecord(entry);
  return t.count !== base.count || t.delay !== base.delay;
}
