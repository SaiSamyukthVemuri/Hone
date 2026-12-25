import { formatAreaLabel, resolveBlockAreas, type BlockArea } from "@/lib/sessions/block-areas";
import { displayArea } from "@/lib/sessions/display-area";
import { sessionBlockSideLabel } from "@/lib/sessions/side-labels";
import type { SessionBlockSide } from "@/lib/types/database";

export type TitledBlock = {
  sort_order?: number | null;
  block_name?: string | null;
  primary_area?: string | null;
  side?: string | null;
  custom_area_detail?: string | null;
  structured_areas?: ReadonlyArray<BlockArea> | null;
};

export function blockAreaTitle(block: TitledBlock): { text: string; placeholder: boolean } {
  const recorded = block.structured_areas ?? [];
  const structured = resolveBlockAreas([...recorded], {
    primary_area: block.primary_area ?? null,
    side: (block.side ?? null) as SessionBlockSide | null,
  });
  const detail = block.custom_area_detail?.trim();
  if (recorded.length > 0 && structured.length > 0) {
    const base = structured.map((a) => formatAreaLabel(a)).join(" · ");
    return { text: detail ? `${base} · ${detail}` : base, placeholder: false };
  }
  const area = displayArea(block.primary_area?.trim() ?? "");
  if (area && area.length > 0) {
    const extras: string[] = [];
    if (block.side && block.side !== "n/a") {
      const label = sessionBlockSideLabel(block.side);
      if (label) extras.push(label);
    }
    if (detail && detail.length > 0) extras.push(detail);
    return { text: extras.length > 0 ? `${area} · ${extras.join(" · ")}` : area, placeholder: false };
  }
  const name = block.block_name?.trim();
  if (name && name.length > 0) return { text: name, placeholder: false };
  return { text: `Treatment area ${block.sort_order}`, placeholder: true };
}
