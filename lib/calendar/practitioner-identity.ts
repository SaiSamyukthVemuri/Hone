import { resolvePractitionerColor } from "@/lib/practitioner-colors";

export type CalendarPractitionerIdentity = {
  name: string;
  swatchClass: string;
  colorLabel: string;
};

export function calendarPractitionerIdentity(
  practitioner:
    | { color?: string | null; display_name?: string | null }
    | null
    | undefined,
): CalendarPractitionerIdentity | null {
  const name = practitioner?.display_name?.trim();
  if (!name) return null;
  const color = resolvePractitionerColor(practitioner?.color);
  return { name, swatchClass: color.bg, colorLabel: color.label };
}

export const CARD_LINE_PX = {
  small: 12.5,
  desktopBody: 13.75,
  mobileBody: 15,
} as const;
const CARD_VERTICAL_PADDING_PX = 8;

export function practitionerRowFits(
  heightPx: number,
  opts: { bodyLinePx: number; serviceRow: boolean },
): boolean {
  const needed =
    CARD_VERTICAL_PADDING_PX +
    CARD_LINE_PX.small +
    opts.bodyLinePx +
    CARD_LINE_PX.small +
    (opts.serviceRow ? CARD_LINE_PX.small : 0);
  return heightPx >= needed;
}

export function practitionerInitials(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
  if (words.length === 0) return "?";
  const first = [...words[0]][0] ?? "";
  const last = words.length > 1 ? ([...words[words.length - 1]][0] ?? "") : "";
  return (first + last).toUpperCase();
}
