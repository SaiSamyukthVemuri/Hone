import { APILUS_MODALITIES_BY_MODE } from "@/lib/constants";

// Chloe's feedback (6 Dec 2026), checked against Dectro's Apilus comparison chart (tableau-comparatif fr24). Which of Hone's stored Apilus
// modalities each machine offers. Only Hone's stored values appear: the chart's plain Thermolysis, ip/dv and pulsed Blend have no Hone value
// (adding one would need a migration of the 0009/0011 allowed-value checks), so they are simply absent.
//
// SELECTION ONLY. Nothing stored is renamed or rewritten: the area's stored value is always kept in the list, so an old reading shows and
// saves back unchanged. With no machine chosen, or one this table cannot place, the list is today's.
type Family = "xcell" | "senior3g" | "junior3g";

const OFFERED: Record<Family, { thermo: readonly string[]; blend: readonly string[] }> = {
  // xCell Pur (Pro offers the same thermolysis and blend set): PicoFlash, MeloFlash, MultiPlex, Synchro (optional on Pur).
  xcell: {
    thermo: ["Picoflash", "Meloflash", "Multiplex", "Synchro"],
    blend: ["Picoblend", "Omniblend", "Multiblend", "Evolublend", "Synchroblend"],
  },
  // Senior 3G: Flash (stored "Thermoflash"), MicroFlash, MultiPlex.
  senior3g: { thermo: ["Multiplex", "Microflash", "Thermoflash"], blend: ["Omniblend", "Multiblend"] },
  // Junior 3G: Flash.
  junior3g: { thermo: ["Thermoflash"], blend: ["Omniblend"] },
};

/**
 * The machine family a chosen-model label ("Dectro xCell", "Dectro Senior 3G", ...) or a saved area's machine profile id
 * ("dectro-apilus:xcell", "dectro-apilus:senior-3g", ...) names, or null.
 */
function familyOf(chosenModel: string | null | undefined): Family | null {
  const m = (chosenModel ?? "").toLowerCase();
  if (/\bxcell\b/.test(m)) return "xcell";
  if (/\bsenior[ -]3g\b/.test(m)) return "senior3g";
  if (/\bjunior[ -]3g\b/.test(m)) return "junior3g";
  return null;
}

/**
 * The modalities to offer for `mode`, narrowed by the area's chosen machine, in Chloe's order, always keeping the stored value
 * when it belongs to this mode's family (a Thermolysis value left in the draft is never offered under Blend, or the reverse).
 */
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
