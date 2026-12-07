export type ProbeBrand = "Sterex" | "Ballet" | "Pro-Tec" | "Velona";
export type ProbeMaterial =
  | "Stainless steel"
  | "Gold"
  | "Insulated"
  | "Isogard"
  | "Isoblend";
export type ProbePieceType = "One-piece" | "Two-piece";
export type ProbeShank = "F" | "K";
export type ProbeLength = "Short" | "Regular";

export type ProbeOption = {
  key: string;
  brand: ProbeBrand;
  material: ProbeMaterial;
  pieceType: ProbePieceType;
  shank: ProbeShank;
  size: string;
  length: ProbeLength | null;
  label: string;
  displayLabel: string;
};

type SizeSpec = { size: string; lengths: ReadonlyArray<ProbeLength | null> };
type VariantSpec = {
  material: ProbeMaterial;
  pieceType: ProbePieceType;
  shank: ProbeShank;
  sizes: ReadonlyArray<SizeSpec>;
};
type BrandSpec = { brand: ProbeBrand; variants: ReadonlyArray<VariantSpec> };

const STEREX_TWO_PIECE_STEEL_SIZES: ReadonlyArray<SizeSpec> = [
  { size: "2", lengths: ["Short"] },
  { size: "3", lengths: ["Regular", "Short"] },
  { size: "4", lengths: ["Regular", "Short"] },
  { size: "5", lengths: ["Regular", "Short"] },
  { size: "6", lengths: ["Regular", "Short"] },
];
const STEREX_TWO_PIECE_GOLD_SIZES: ReadonlyArray<SizeSpec> = [
  { size: "2", lengths: ["Short"] },
  { size: "3", lengths: ["Regular", "Short"] },
  { size: "4", lengths: ["Regular", "Short"] },
  { size: "5", lengths: ["Regular", "Short"] },
];
const F2_TO_F5_NO_LENGTH: ReadonlyArray<SizeSpec> = [
  { size: "2", lengths: [null] },
  { size: "3", lengths: [null] },
  { size: "4", lengths: [null] },
  { size: "5", lengths: [null] },
];

const STEREX: BrandSpec = {
  brand: "Sterex",
  variants: [
    {
      material: "Stainless steel",
      pieceType: "Two-piece",
      shank: "F",
      sizes: STEREX_TWO_PIECE_STEEL_SIZES,
    },
    {
      material: "Gold",
      pieceType: "Two-piece",
      shank: "F",
      sizes: STEREX_TWO_PIECE_GOLD_SIZES,
    },
    {
      material: "Insulated",
      pieceType: "Two-piece",
      shank: "F",
      sizes: STEREX_TWO_PIECE_GOLD_SIZES,
    },
    {
      material: "Stainless steel",
      pieceType: "One-piece",
      shank: "F",
      sizes: F2_TO_F5_NO_LENGTH,
    },
  ],
};

const BALLET_SHAPES: ReadonlyArray<{
  shank: ProbeShank;
  size: string;
  length: ProbeLength;
}> = [
  { shank: "F", size: "2", length: "Short" },
  { shank: "F", size: "2", length: "Regular" },
  { shank: "F", size: "3", length: "Regular" },
  { shank: "K", size: "3", length: "Regular" },
  { shank: "F", size: "4", length: "Regular" },
  { shank: "K", size: "4", length: "Regular" },
  { shank: "F", size: "5", length: "Regular" },
  { shank: "K", size: "5", length: "Regular" },
  { shank: "F", size: "6", length: "Regular" },
  { shank: "K", size: "6", length: "Regular" },
];
const STEEL_GOLD_INSULATED: ReadonlyArray<ProbeMaterial> = [
  "Stainless steel",
  "Gold",
  "Insulated",
];

function balletVariants(): ReadonlyArray<VariantSpec> {
  return STEEL_GOLD_INSULATED.flatMap((material) =>
    BALLET_SHAPES.map((shape) => ({
      material,
      pieceType: "One-piece" as const,
      shank: shape.shank,
      sizes: [{ size: shape.size, lengths: [shape.length] }],
    })),
  );
}

const BALLET: BrandSpec = {
  brand: "Ballet",
  variants: balletVariants(),
};

const PROTEC_SHANKS: ReadonlyArray<ProbeShank> = ["F", "K"];
const PROTEC_SIZES: ReadonlyArray<string> = ["1", "2", "3", "4", "5"];
const PROTEC_MATERIALS: ReadonlyArray<ProbeMaterial> = [
  "Isogard",
  "Isoblend",
  "Stainless steel",
];

function protecVariants(): ReadonlyArray<VariantSpec> {
  return PROTEC_MATERIALS.flatMap((material) =>
    PROTEC_SHANKS.map((shank) => ({
      material,
      pieceType: "Two-piece" as const,
      shank,
      sizes: PROTEC_SIZES.map((size) => ({ size, lengths: [null] })),
    })),
  );
}

const PROTEC: BrandSpec = {
  brand: "Pro-Tec",
  variants: protecVariants(),
};

const VELONA: BrandSpec = {
  brand: "Velona",
  variants: STEEL_GOLD_INSULATED.map((material) => ({
    material,
    pieceType: "One-piece",
    shank: "F",
    sizes: F2_TO_F5_NO_LENGTH,
  })),
};

const BRAND_SPECS: ReadonlyArray<BrandSpec> = [STEREX, BALLET, PROTEC, VELONA];

export const PROBE_BRANDS: ReadonlyArray<ProbeBrand> = BRAND_SPECS.map(
  (b) => b.brand,
);

function slug(part: string): string {
  return part
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function buildLabel(
  shank: ProbeShank,
  size: string,
  length: ProbeLength | null,
): string {
  const base = `${shank}${size}`;
  return length ? `${base} ${length}` : base;
}

function buildKey(o: {
  brand: ProbeBrand;
  material: ProbeMaterial;
  pieceType: ProbePieceType;
  shank: ProbeShank;
  size: string;
  length: ProbeLength | null;
}): string {
  return [
    slug(o.brand),
    slug(o.material),
    slug(o.pieceType),
    slug(`${o.shank}${o.size}`),
    o.length ? slug(o.length) : "na",
  ].join("-");
}

function buildDisplayLabel(o: {
  brand: ProbeBrand;
  material: ProbeMaterial;
  pieceType: ProbePieceType;
  label: string;
}): string {
  return `${o.brand} · ${o.material} · ${o.pieceType} · ${o.label}`;
}

function claimUniqueKey(seen: Set<string>, key: string): void {
  if (seen.has(key)) {
    throw new Error(`Duplicate probe option key generated: ${key}`);
  }
  seen.add(key);
}

function expand(): ReadonlyArray<ProbeOption> {
  const out: ProbeOption[] = [];
  const seen = new Set<string>();
  for (const spec of BRAND_SPECS) {
    for (const variant of spec.variants) {
      for (const sizeSpec of variant.sizes) {
        for (const length of sizeSpec.lengths) {
          const label = buildLabel(variant.shank, sizeSpec.size, length);
          const key = buildKey({
            brand: spec.brand,
            material: variant.material,
            pieceType: variant.pieceType,
            shank: variant.shank,
            size: sizeSpec.size,
            length,
          });
          claimUniqueKey(seen, key);
          out.push({
            key,
            brand: spec.brand,
            material: variant.material,
            pieceType: variant.pieceType,
            shank: variant.shank,
            size: sizeSpec.size,
            length,
            label,
            displayLabel: buildDisplayLabel({
              brand: spec.brand,
              material: variant.material,
              pieceType: variant.pieceType,
              label,
            }),
          });
        }
      }
    }
  }
  return out;
}

export const PROBE_OPTIONS: ReadonlyArray<ProbeOption> = expand();

const OPTIONS_BY_KEY: ReadonlyMap<string, ProbeOption> = new Map(
  PROBE_OPTIONS.map((o) => [o.key, o]),
);

export function findProbeOptionByKey(
  key: string | null | undefined,
): ProbeOption | undefined {
  if (!key) return undefined;
  return OPTIONS_BY_KEY.get(key);
}

export function isValidProbeOptionKey(key: string | null | undefined): boolean {
  return findProbeOptionByKey(key) !== undefined;
}

export function getProbeDisplayLabel(option: ProbeOption): string {
  return option.displayLabel;
}

export function getMaterialsForBrand(
  brand: ProbeBrand,
): ReadonlyArray<ProbeMaterial> {
  const seen = new Set<ProbeMaterial>();
  const ordered: ProbeMaterial[] = [];
  for (const o of PROBE_OPTIONS) {
    if (o.brand !== brand) continue;
    if (seen.has(o.material)) continue;
    seen.add(o.material);
    ordered.push(o.material);
  }
  return ordered;
}

export function getProbeOptionsFor(
  brand: ProbeBrand,
  material: ProbeMaterial,
): ReadonlyArray<ProbeOption> {
  return PROBE_OPTIONS.filter(
    (o) => o.brand === brand && o.material === material,
  );
}
