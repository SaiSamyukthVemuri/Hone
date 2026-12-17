import type { HexColor } from "./types";

const HEX = /^#[0-9a-fA-F]{6}$/;

export function isHexColor(value: unknown): value is HexColor {
  return typeof value === "string" && HEX.test(value);
}

function channel(c: number): number {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: HexColor): number {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

export function contrastRatio(a: HexColor, b: HexColor): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export const AA_TEXT = 4.5;

export function readableOn(background: HexColor): HexColor {
  return contrastRatio("#FFFFFF", background) >= contrastRatio("#111111", background) ? "#FFFFFF" : "#111111";
}

export function ensureContrast(foreground: HexColor, background: HexColor, min = AA_TEXT): HexColor {
  return contrastRatio(foreground, background) >= min ? foreground : readableOn(background);
}
