type FindingRow = {
  key: string;
  label: string;
  choices: readonly (readonly [string, string])[];
  exclusive?: boolean;
};

export const FINDING_ROWS: readonly FindingRow[] = [
  { key: "redness", label: "Redness", exclusive: true, choices: [
    ["Mild", "Mild redness"], ["Moderate", "Moderate redness"], ["Intense", "Intense redness"],
  ] },
  { key: "swelling", label: "Swelling", exclusive: true, choices: [
    ["Mild", "Mild swelling"], ["Moderate", "Moderate swelling"], ["Intense", "Intense swelling"],
  ] },
  { key: "hair", label: "Hair", choices: [
    ["Fine", "Fine hair"], ["Medium", "Medium hair"], ["Coarse", "Coarse hair"],
  ] },
  { key: "density", label: "Density", choices: [
    ["Light", "Light density"], ["Medium", "Medium density"], ["Dense", "Dense hair"],
  ] },
  { key: "hair-type", label: "Hair type", choices: [
    ["Vellus", "Vellus hair"], ["Accelerated vellus", "Accelerated vellus hair"], ["Terminal", "Terminal hair"],
  ] },
  { key: "follicle", label: "Follicle", choices: [
    ["Shallow", "Shallow follicles"], ["Deep", "Deep follicles"], ["Curved", "Curved follicles"],
    ["Well-hydrated", "Well-hydrated follicles"], ["Dehydrated", "Dehydrated follicles"],
  ] },
  { key: "stage", label: "Stage", choices: [
    ["Anagen", "Anagen"], ["Catagen", "Catagen"], ["Telogen", "Telogen"],
  ] },
  { key: "skin", label: "Skin", choices: [
    ["PIE", "PIE"], ["PIH", "PIH"], ["Acne", "Acne"], ["Rosacea", "Rosacea"],
  ] },
  { key: "clearance", label: "Clearance", exclusive: true, choices: [
    ["Partial", "Partial clearance"], ["Almost full", "Almost full clearance"], ["Full", "Full clearance"],
  ] },
  { key: "sensitivity", label: "Sensitivity", choices: [
    ["Sensitive skin", "Sensitive skin"], ["Sensitivity", "Sensitivity"],
  ] },
  { key: "more", label: "Other", choices: [
    ["No visible reaction", "No visible reaction"], ["Irritation", "Irritation"], ["Other", "Other"],
  ] },
];

export const FINDING_VALUES = FINDING_ROWS.flatMap(row => row.choices.map(([, value]) => value));

export const CUSTOM_PREFIX = "Custom: ";
export const CUSTOM_MAX_LENGTH = 60;

export function customFinding(label: string): string | undefined {
  const cleaned = label.trim().replace(/\s+/gu, " ");
  if (!cleaned || cleaned.length > CUSTOM_MAX_LENGTH || /[\p{Cc}\p{Cf}]/u.test(cleaned)) return;
  return CUSTOM_PREFIX + cleaned;
}
