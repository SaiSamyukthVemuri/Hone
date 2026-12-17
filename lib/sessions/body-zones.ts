import { AREA_REGIONS, OTHER_AREA } from "@/lib/constants";

export type BodyZoneId =
  | "face"
  | "neck"
  | "torso"
  | "arms"
  | "legs"
  | "intimate"
  | "other";

export type BodyZone = {
  id: BodyZoneId;
  label: string;
  areas: ReadonlyArray<string>;
};

export const BODY_ZONES: ReadonlyArray<BodyZone> = [
  {
    id: "face",
    label: "Face",
    areas: ["Upper lip", "Chin", "Jawline", "Cheeks", "Sideburns", "Eyebrows", "Ears"],
  },
  { id: "neck", label: "Neck", areas: ["Neck"] },
  { id: "torso", label: "Torso", areas: ["Chest", "Abdomen", "Back", "Areolas"] },
  { id: "arms", label: "Arms", areas: ["Underarms", "Forearms", "Hands"] },
  { id: "legs", label: "Legs", areas: ["Thighs", "Lower legs", "Feet"] },
  {
    id: "intimate",
    label: "Bikini / intimate",
    areas: ["Bikini", "Brazilian", "Buttocks"],
  },
  { id: "other", label: "Other", areas: [] },
];

const CANONICAL_AREAS: ReadonlySet<string> = new Set(
  AREA_REGIONS.flatMap((g) => g.areas),
);

export function isCanonicalBodyArea(area: string): boolean {
  return CANONICAL_AREAS.has(area.trim());
}

export function zoneForArea(area: string): BodyZoneId | null {
  const a = area.trim();
  if (!a) return null;
  for (const z of BODY_ZONES) {
    if (z.areas.includes(a)) return z.id;
  }
  return "other";
}

export { OTHER_AREA };
