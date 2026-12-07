import { blockAreasLabel, type BlockArea } from "@/lib/sessions/block-areas";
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

function composeBlockAreaText(block: SessionBlockAreaInput): string | null {
  const label = blockAreasLabel(block?.structured_areas ?? null, {
    primary_area: block?.primary_area ?? null,
    side: block?.side ?? null,
  });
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
): string | null {
  if (!sessionBlockId) return null;
  const text = composeBlockAreaText(block);
  if (!text) return "Area not recorded";
  return `Treatment area: ${text}`;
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
