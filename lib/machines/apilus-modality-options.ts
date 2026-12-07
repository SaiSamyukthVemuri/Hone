import { APILUS_MODALITIES_BY_MODE } from "@/lib/constants";

type Family = "xcell" | "senior3g" | "junior3g";

const OFFERED: Record<Family, { thermo: readonly string[]; blend: readonly string[] }> = {
  xcell: {
    thermo: ["Picoflash", "Meloflash", "Multiplex", "Synchro"],
    blend: ["Picoblend", "Omniblend", "Multiblend", "Evolublend", "Synchroblend"],
  },
  senior3g: { thermo: ["Multiplex", "Microflash", "Thermoflash"], blend: ["Omniblend", "Multiblend"] },
  junior3g: { thermo: ["Thermoflash"], blend: ["Omniblend"] },
};

function familyOf(chosenModel: string | null | undefined): Family | null {
  const m = (chosenModel ?? "").toLowerCase();
  if (/\bxcell\b/.test(m)) return "xcell";
  if (/\bsenior[ -]3g\b/.test(m)) return "senior3g";
  if (/\bjunior[ -]3g\b/.test(m)) return "junior3g";
  return null;
}

export function selectableApilusModalities(mode: string, chosenModel: string | null | undefined, stored: string | null | undefined, draft?: string | null): string[] {
  if (mode !== "thermo" && mode !== "blend") return [];
  const all = APILUS_MODALITIES_BY_MODE[mode];
  const family = familyOf(chosenModel);
  const offered = family ? all.filter((v) => OFFERED[family][mode].includes(v)) : [...all];
  for (const value of [stored, draft]) {
    const keep = value?.trim();
    if (keep && all.includes(keep) && !offered.includes(keep)) offered.push(keep);
  }
  return offered;
}
