import { APILUS_3G_TEXT_PROFILES } from "@/lib/machines/apilus-3g";
import { modeFields, type MachineField } from "@/lib/machines/profile-contract";
import { validateReading } from "@/lib/machines/validate-reading";
import type { Candidate, Review } from "./types";
import { supportsDisplay, type SelectedMachine } from "./supported";

function refuse(reason: string): Review {
  return { fields: [], warnings: [reason] };
}

function label(text: string): string {
  return text.trim().replace(/[ \t]+/g, " ").replace(/^H\.?F\.? /i, "HF ").toLowerCase();
}

function readLine(source: string, field: MachineField): string | undefined {
  const match = /^([A-Za-z. \t]+?)(?:[ \t]*:[ \t]*|[ \t]+)([0-9]{1,4}(?:\.[0-9]{1,3})?)[ \t]*(%|s|mA)?$/.exec(source);
  if (!match || label(match[1]) !== label(field.nativeLabel)) return;

  const [, title, digits, unit = ""] = match;
  if (field.unit === "mA" && !title.endsWith("mA")) return;
  const expected = field.unit === "count" ? "" : field.unit;
  if (unit !== expected && !(field.unit === "mA" && unit === "")) return;
  if ((digits.split(".")[1]?.length ?? 0) !== field.decimals) return;
  if (Number(digits) <= 0 || (field.unit === "%" && Number(digits) > 100)) return;
  return digits;
}

export function readMachine(text: string, selected?: SelectedMachine): Review {
  if (text.length > 1024) return refuse("Crop the image to one machine screen.");
  const [model, modeName, ...lines] = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (!model || !modeName) return refuse("Include the machine model and mode on separate lines.");

  const name = label(model).replace(/^dectro /, "").replace(/^apilus /, "");
  const profile = APILUS_3G_TEXT_PROFILES.find(p => label(p.model) === name);
  const mode = profile?.modes.find(m => label(m.nativeLabel) === label(modeName));
  if (!profile || !mode || !supportsDisplay(profile.profileId, profile.version, mode.key) ||
      profile.availability !== "active" || mode.availability !== "active" || mode.captureHold) {
    return refuse("Check the model and mode. Hone could not match this screen.");
  }

  if (selected && (selected.profileId !== profile.profileId || selected.version !== profile.version || selected.modeKey !== mode.key)) {
    return refuse("This screen does not match the selected machine and mode.");
  }

  const required = modeFields(mode).filter(({ field }) => !field.optional);
  if (lines.length !== required.length) {
    return refuse("Use one screen with each labelled reading shown once.");
  }
  const fields: Candidate[] = [
    { key: "model", label: "Machine", value: profile.model, source: model },
    { key: "mode", label: "Mode", value: mode.nativeLabel, source: modeName },
  ];
  for (const { field, stageKey } of required) {
    const found = lines.flatMap(source => {
      const value = readLine(source, field);
      return value ? [{ value, source }] : [];
    });
    if (found.length !== 1) return refuse(`Check the label, digits and unit for ${field.nativeLabel}.`);
    const { value, source } = found[0];
    const result = validateReading({
      profileId: profile.profileId, version: profile.version, modeKey: mode.key, stageKey,
      fieldKey: field.key, value: { kind: "value", value: Number(value) }, source: "machine-displayed",
    });
    if (!result.ok || result.notes.some(note => note.code !== "provenance_mismatch")) {
      return refuse(`Check ${field.nativeLabel} against the machine.`);
    }
    const unit = field.unit === "count" || field.unit === "mA" ? "" : ` (${field.unit})`;
    fields.push({ key: field.key, label: field.nativeLabel + unit, value, source });
  }
  return { fields, warnings: ["Check every digit against the display. This transcription does not verify settings or machine limits."] };
}
