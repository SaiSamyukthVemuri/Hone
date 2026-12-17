import { AREAS, AREA_REGIONS, OTHER_AREA, PRACTITIONER_ONLY_AREAS } from "@/lib/constants";

export const TREATMENT_AREA_IDS = [
  "upper_lip",
  "chin",
  "jawline",
  "cheeks",
  "sideburns",
  "eyebrows",
  "full_face",
  "neck",
  "ears",
  "chest",
  "abdomen",
  "back",
  "underarms",
  "forearms",
  "hands",
  "thighs",
  "lower_legs",
  "feet",
  "bikini",
  "brazilian",
  "buttocks",
] as const;

export type TreatmentAreaId = (typeof TREATMENT_AREA_IDS)[number];

export const TREATMENT_AREA_LABEL: Readonly<Record<TreatmentAreaId, string>> = {
  upper_lip: "Upper lip",
  chin: "Chin",
  jawline: "Jawline",
  cheeks: "Cheeks",
  sideburns: "Sideburns",
  eyebrows: "Eyebrows",
  full_face: "Full face",
  neck: "Neck",
  ears: "Ears",
  chest: "Chest",
  abdomen: "Abdomen",
  back: "Back",
  underarms: "Underarms",
  forearms: "Forearms",
  hands: "Hands",
  thighs: "Thighs",
  lower_legs: "Lower legs",
  feet: "Feet",
  bikini: "Bikini",
  brazilian: "Brazilian",
  buttocks: "Buttocks",
};

export const TREATMENT_AREA_REGIONS: ReadonlyArray<{
  region: string;
  areaIds: ReadonlyArray<TreatmentAreaId>;
}> = [
  {
    region: "Face & neck",
    areaIds: [
      "upper_lip",
      "chin",
      "jawline",
      "cheeks",
      "sideburns",
      "eyebrows",
      "neck",
      "ears",
      "full_face",
    ],
  },
  { region: "Torso", areaIds: ["chest", "abdomen", "back", "underarms"] },
  { region: "Limbs", areaIds: ["forearms", "hands", "thighs", "lower_legs", "feet"] },
  { region: "Intimate", areaIds: ["bikini", "brazilian", "buttocks"] },
];

const ID_SET: ReadonlySet<string> = new Set<string>(TREATMENT_AREA_IDS);

export function canonicalProspectAreaLabels(): ReadonlyArray<string> {
  return AREAS.filter((label) => label !== OTHER_AREA && !PRACTITIONER_ONLY_AREAS.includes(label));
}

export function canonicalRegionNames(): ReadonlyArray<string> {
  return AREA_REGIONS.map((entry) => entry.region);
}

export function isTreatmentAreaId(value: unknown): value is TreatmentAreaId {
  return typeof value === "string" && ID_SET.has(value);
}

export function treatmentAreaLabel(id: TreatmentAreaId): string {
  return TREATMENT_AREA_LABEL[id];
}

export function summariseTreatmentAreas(
  ids: ReadonlyArray<TreatmentAreaId>,
): string {
  const chosen = new Set<string>(ids);
  return TREATMENT_AREA_IDS.filter((id) => chosen.has(id))
    .map(treatmentAreaLabel)
    .join(", ");
}

export type AreaSelectionRefusal =
  | "not_an_array"
  | "empty_selection"
  | "unknown_area"
  | "too_many";

export type AreaSelectionResult =
  | { ok: true; value: ReadonlyArray<TreatmentAreaId> }
  | { ok: false; code: AreaSelectionRefusal };

export const TREATMENT_AREA_SELECTION_MAX = TREATMENT_AREA_IDS.length;

export function parseTreatmentAreaIds(raw: unknown): AreaSelectionResult {
  if (!Array.isArray(raw)) return { ok: false, code: "not_an_array" };
  if (raw.length > TREATMENT_AREA_SELECTION_MAX) {
    return { ok: false, code: "too_many" };
  }
  const seen = new Set<TreatmentAreaId>();
  for (const entry of raw) {
    if (!isTreatmentAreaId(entry)) return { ok: false, code: "unknown_area" };
    seen.add(entry);
  }
  if (seen.size === 0) return { ok: false, code: "empty_selection" };
  return { ok: true, value: TREATMENT_AREA_IDS.filter((id) => seen.has(id)) };
}
