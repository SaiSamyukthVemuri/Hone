export const GSM7_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?" +
  "¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";

export const GSM7_EXTENSION = "\f^{}\\[~]|€";

export const GSM7_SEGMENT_UNITS = 160;

const BASIC = new Set(GSM7_BASIC);
const EXTENSION = new Set(GSM7_EXTENSION);

export function gsm7CharUnits(ch: string): 1 | 2 | null {
  if (BASIC.has(ch)) return 1;
  if (EXTENSION.has(ch)) return 2;
  return null;
}

const GSM7_JOINED_UNITS = 153;
const UCS2_UNITS = 70;
const UCS2_JOINED_UNITS = 67;

// Constraint: as Twilio bills it; a character outside GSM-7 makes the whole text the shorter kind.
export function smsParts(text: string): number {
  const units = gsm7Units(text);
  const [length, alone, joined] = units === null ? [text.length, UCS2_UNITS, UCS2_JOINED_UNITS] : [units, GSM7_SEGMENT_UNITS, GSM7_JOINED_UNITS];
  return length <= alone ? 1 : Math.ceil(length / joined);
}

export function gsm7Units(text: string): number | null {
  let units = 0;
  for (const ch of text) {
    const u = gsm7CharUnits(ch);
    if (u === null) return null;
    units += u;
  }
  return units;
}
