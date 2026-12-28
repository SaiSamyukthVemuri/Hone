import type { SessionBlockSide } from "@/lib/types/database";

export const BILATERAL_LABEL = "Bilateral";

export const SESSION_BLOCK_SIDE_OPTIONS: ReadonlyArray<{
  value: SessionBlockSide;
  label: string;
}> = [
  { value: "center", label: "Center" },
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "bilateral", label: BILATERAL_LABEL },
  { value: "n/a", label: "n/a" },
];

export function sessionBlockSideLabel(
  side: SessionBlockSide | string | null | undefined,
): string | null {
  if (!side) return null;
  const option = SESSION_BLOCK_SIDE_OPTIONS.find((o) => o.value === side);
  return option ? option.label : side;
}
