import { blockAreasLabel, resolveBlockAreas, type BlockArea } from "@/lib/sessions/block-areas";
import type { SessionBlockSide } from "@/lib/types/database";

export type PhotoScopeLabel =
  | "Client photo"
  | "Session photo"
  | "Treatment area photo";

export type SessionBlockAreaInput = {
  primary_area: string | null;
  side: SessionBlockSide | null;
  custom_area_detail: string | null;
  structured_areas?: ReadonlyArray<BlockArea> | null;
} | null;

function composeBlockAreaText(block: SessionBlockAreaInput, omitLaterality = false): string | null {
  const areas = block?.structured_areas;
  const legacy = {
    primary_area: block?.primary_area ?? null,
    side: block?.side ?? null,
  };
  const label = omitLaterality
    ? [...new Set(resolveBlockAreas(areas, legacy).map(({ area }) => area.trim()).filter(Boolean))].join(" · ")
    : blockAreasLabel(areas, legacy);
  if (!label) return null;
  const detail = block?.custom_area_detail?.trim();
  return detail ? `${label} · ${detail}` : label;
}

export function treatmentPhotoScopeLabel(input: {
  sessionId: string | null;
  sessionBlockId: string | null;
}): PhotoScopeLabel {
  if (input.sessionBlockId) return "Treatment area photo";
  if (input.sessionId) return "Session photo";
  return "Client photo";
}

export function treatmentPhotoAreaLabel(
  sessionBlockId: string | null,
  block: SessionBlockAreaInput,
  { omitLaterality = false, includeScope = true }: { omitLaterality?: boolean; includeScope?: boolean } = {},
): string | null {
  if (!sessionBlockId) return null;
  const text = composeBlockAreaText(block, omitLaterality);
  if (!text) return "Area not recorded";
  return includeScope ? `Treatment area: ${text}` : text;
}

export function sessionBlockOptionLabel(block: SessionBlockAreaInput): string {
  return composeBlockAreaText(block) ?? "Area not recorded";
}

export function canLabelPhotoAttachment(
  context: "client" | "session" | "block",
  session: { recordStatus: string | null } | null,
): boolean {
  return context !== "client" && session !== null &&
    session.recordStatus !== "finalized" && session.recordStatus !== "void";
}
