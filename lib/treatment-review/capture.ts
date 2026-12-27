import { APILUS_3G_PROFILES } from "../machines/apilus-3g";

export const demoScreen = "Senior 3G\nThermo Flash\nH.F. time 0.04 s\nH.F. intensity 32%\nPulse 2";

const profile = APILUS_3G_PROFILES.find(p => p.model === "Senior 3G")!;
const mode = profile.modes.find(m => m.key === "flash")!;

const patterns: Record<string, RegExp> = {
  hf_pulse_time: /^h\.?f\.? time (\d+\.\d{2})\s*s$/i,
  hf_intensity: /^h\.?f\.? intensity (\d{1,3})\s*%$/i,
  pulse_count: /^pulse (\d{1,4})$/i,
};

// Constraint: Read-only transcription. This model is held in the clinical catalogue.
export function inspectScreen(text: string) {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const identified = lines[0]?.toLowerCase() === profile.model.toLowerCase()
    && lines[1]?.toLowerCase() === mode.nativeLabel.toLowerCase();
  const fields = mode.fields.map(field => {
    const matches = lines.slice(2).map(line => line.match(patterns[field.key])).filter(match => match != null);
    const raw = identified && matches.length === 1 ? matches[0][1] : null;
    const valid = raw !== null && Number(raw) > 0 && (field.unit !== "%" || Number(raw) <= 100);
    return { key: field.key, label: field.nativeLabel, unit: field.unit, value: valid ? raw : null };
  });
  const complete = identified && lines.length === 2 + fields.length && fields.every(f => f.value !== null);
  return { identified, complete, fields, model: profile.model, mode: mode.nativeLabel };
}

export function confirmScreen(text: string, checkedText: string | null) {
  const screen = inspectScreen(text);
  if (!screen.complete || checkedText !== text) return null;
  return { ...screen, previewOnly: true as const };
}
