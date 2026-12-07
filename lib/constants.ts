export const AREAS: ReadonlyArray<string> = [
  "Upper lip",
  "Chin",
  "Jawline",
  "Cheeks",
  "Sideburns",
  "Eyebrows",
  "Full face",
  "Neck",
  "Ears",
  "Chest",
  "Abdomen",
  "Back",
  "Underarms",
  "Forearms",
  "Hands",
  "Thighs",
  "Lower legs",
  "Feet",
  "Bikini",
  "Brazilian",
  "Buttocks",
  "Areolas",
  "Other",
];

export const AREA_REGIONS: ReadonlyArray<{
  region: string;
  areas: ReadonlyArray<string>;
}> = [
  {
    region: "Face & neck",
    areas: [
      "Upper lip",
      "Chin",
      "Jawline",
      "Cheeks",
      "Sideburns",
      "Eyebrows",
      "Neck",
      "Ears",
    ],
  },
  {
    region: "Torso",
    areas: ["Chest", "Abdomen", "Back", "Underarms", "Areolas"],
  },
  {
    region: "Limbs",
    areas: ["Forearms", "Hands", "Thighs", "Lower legs", "Feet"],
  },
  {
    region: "Intimate",
    areas: ["Bikini", "Brazilian", "Buttocks"],
  },
];

export const OTHER_AREA = "Other";

export const PRACTITIONER_ONLY_AREAS: ReadonlyArray<string> = ["Areolas"];

export const LASER_ZONES: ReadonlyArray<string> = [
  "Upper lip",
  "Chin",
  "Cheeks",
  "Full face",
  "Sideburns",
  "Neck",
  "Chest",
  "Stomach",
  "Back",
  "Underarms",
  "Bikini",
  "Brazilian",
  "Buttocks",
  "Forearms",
  "Full arms",
  "Thighs",
  "Lower legs",
  "Full legs",
  "Hands",
  "Feet",
  "Other",
];

export const PROBE_SIZES: ReadonlyArray<string> = [
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
];

export const ELECTROLYSIS_MODES: ReadonlyArray<{
  value: "thermo" | "galv" | "blend";
  label: string;
}> = [
  { value: "thermo", label: "Thermolysis" },
  { value: "blend", label: "Blend" },
  { value: "galv", label: "Galvanic" },
];

export const FITZPATRICK_TYPES: ReadonlyArray<{ value: number; label: string }> = [
  { value: 1, label: "I" },
  { value: 2, label: "II" },
  { value: 3, label: "III" },
  { value: 4, label: "IV" },
  { value: 5, label: "V" },
  { value: 6, label: "VI" },
];

export const COMMON_COMMENTS: ReadonlyArray<string> = [
  "Dehydrated follicles",
  "Hyperpigmentation",
  "Sensitive skin",
  "Coarse hair",
  "Fine hair",
  "Deep follicles",
  "Curved follicles",
  "Redness (erythema)",
  "Slight swelling (edema)",
  "Client tolerated well",
  "Lots of anagen",
  "Lots of catagen",
  "Lots of telogen",
  "Shallow follicles",
];

export const APILUS_MODALITIES_BY_MODE: Record<
  "thermo" | "blend",
  ReadonlyArray<string>
> = {
  thermo: [
    "Picoflash",
    "Meloflash",
    "Multiplex",
    "Synchro",
    "Microflash",
    "Thermoflash",
  ],
  blend: [
    "Picoblend",
    "Omniblend",
    "Multiblend",
    "Evolublend",
    "Synchroblend",
  ],
};

export const ALL_APILUS_MODALITIES: ReadonlyArray<string> = [
  ...APILUS_MODALITIES_BY_MODE.thermo,
  ...APILUS_MODALITIES_BY_MODE.blend,
];

export const APILUS_MODALITY_LABELS: Readonly<Record<string, string>> = {
  Picoflash: "PicoFlash",
  Meloflash: "MeloFlash",
  Multiplex: "MultiPlex",
  Synchro: "Synchro",
  Microflash: "MicroFlash",
  Thermoflash: "Flash",
  Picoblend: "PicoBlend",
  Omniblend: "OmniBlend",
  Multiblend: "MultiBlend",
  Evolublend: "Evolution Blend",
  Synchroblend: "SynchroBlend",
};

export function apilusModalityLabel(value: string | null | undefined): string {
  if (!value) return "";
  return APILUS_MODALITY_LABELS[value] ?? value;
}

export const PROBE_TYPES: ReadonlyArray<string> = [
  "Stainless steel regular",
  "Stainless steel gold",
  "IBL",
  "ITH",
];

export const MACHINE_FREQUENCIES: ReadonlyArray<string> = [
  "13.56 MHz",
  "27.12 MHz",
];

export const LASER_OBSERVATION_CHIPS: ReadonlyArray<string> = [
  "Follicular erythema",
  "Follicular edema",
  "Very sensitive",
  "Client tolerated well",
  "Mild redness",
  "Some discomfort",
];

export const COMMON_ALLERGIES: ReadonlyArray<string> = [
  "Nickel / metal sensitivity",
  "Latex",
  "Fragrance / perfume",
  "Topical anesthetic (lidocaine, benzocaine)",
  "Adhesive bandages",
  "Hydrogen peroxide",
  "Aloe",
];

export const COMMON_SKIN_CONDITIONS: ReadonlyArray<string> = [
  "Acne-prone",
  "Rosacea",
  "Hidradenitis suppurativa",
  "Eczema / atopic dermatitis",
  "Psoriasis",
  "Hyperpigmentation tendency",
  "Hypopigmentation tendency",
  "Keloid scarring history",
  "Recent sun exposure",
  "Currently pregnant",
];

export const FLUENCE_MIN = 1;
export const FLUENCE_MAX = 100;
export const FLUENCE_DEFAULT = 30;

export const PULSE_COUNT_MIN = 1;
export const PULSE_COUNT_MAX = 10;
export const PULSE_COUNT_DEFAULT = 1;

export const PULSE_DELAY_MIN = 0.03;
export const PULSE_DELAY_MAX = 1.9;
export const PULSE_DELAY_DEFAULT = 0.5;
export const PULSE_DELAY_RANGE_ERROR =
  "Pulse delay must be between 0.03 and 1.90 seconds.";
