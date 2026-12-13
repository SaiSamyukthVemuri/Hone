import type { ProfileTab } from "@/lib/clients/profile-tabs";
import { getPhotoConsentStateForClient } from "@/lib/consent/queries";
import { photoConsentSummary, type PhotoConsentSummary } from "@/lib/consent/signed-record";
import { dbErrorCode } from "@/lib/logging/error-class";
import { getSessionBlockAreasByBlockIds } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { formatStudioDate } from "@/lib/clients/last-visit";
import { signTreatmentImageUrl } from "../../images/sign-treatment-image";
import { treatmentPhotoAreaLabel, type SessionBlockAreaInput } from "../../images/photo-context";

export const PHOTOS_TAB_LIMIT = 24;

export type PhotoStage = "before" | "after" | null;

export type ProfilePhoto = {
  id: string;
  captureStage: PhotoStage;
  takenAt: string;
  dateLabel: string;
  areaLabel: string | null;
  note: string | null;
  previewUrl: string | null;
  thumbUrl: string | null;
};

export type PhotosTabData = {
  photos: ProfilePhoto[];
  more: boolean;
  consent: PhotoConsentSummary | null;
};

type MetaRow = {
  id: string;
  created_at: string;
  session_block_id: string | null;
  practitioner_note: string | null;
  capture_stage: PhotoStage;
  sessions: { started_at: string } | { started_at: string }[] | null;
  session_blocks: SessionBlockAreaInput | SessionBlockAreaInput[];
};

export async function loadPhotosTabData(args: {
  activeTab: ProfileTab;
  studioId: string;
  clientId: string;
  timeZone: string;
}): Promise<PhotosTabData | null> {
  if (args.activeTab !== "photos") return null;
  const { studioId, clientId } = args;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("treatment_images")
    .select(
      "id, created_at, session_block_id, practitioner_note, capture_stage, sessions ( started_at ), session_blocks ( primary_area, side, custom_area_detail )",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(PHOTOS_TAB_LIMIT + 1);
  if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  const meta = ((data ?? []) as MetaRow[]).slice(0, PHOTOS_TAB_LIMIT);
  const areas = await getSessionBlockAreasByBlockIds(
    meta.map((m) => m.session_block_id).filter((x): x is string => Boolean(x)),
    studioId,
  );
  const photos = await Promise.all(
    meta.map(async (m): Promise<ProfilePhoto> => {
      const original = await signTreatmentImageUrl(studioId, { imageId: m.id, clientId }, `/clients/[id]?tab=photos`);
      const thumb = original.ok
        ? await signTreatmentImageUrl(studioId, { imageId: m.id, clientId, variant: "thumb" }, `/clients/[id]?tab=photos`)
        : null;
      const rawBlock = Array.isArray(m.session_blocks) ? (m.session_blocks[0] ?? null) : (m.session_blocks ?? null);
      const block: SessionBlockAreaInput = rawBlock
        ? { ...rawBlock, structured_areas: m.session_block_id ? (areas.get(m.session_block_id) ?? []) : [] }
        : null;
      const session = Array.isArray(m.sessions) ? (m.sessions[0] ?? null) : (m.sessions ?? null);
      const area = treatmentPhotoAreaLabel(m.session_block_id, block);
      return {
        id: m.id,
        captureStage: m.capture_stage ?? null,
        takenAt: session?.started_at ?? m.created_at,
        dateLabel: formatStudioDate(session?.started_at ?? m.created_at, args.timeZone),
        areaLabel: area ? area.replace(/^Treatment area: /, "") : null,
        note: m.practitioner_note ?? null,
        previewUrl: original.ok ? original.url : null,
        thumbUrl: thumb && thumb.ok ? thumb.url : null,
      };
    }),
  );
  const consentState = await getPhotoConsentStateForClient(studioId, clientId);
  return {
    photos,
    more: (data ?? []).length > PHOTOS_TAB_LIMIT,
    consent: consentState ? photoConsentSummary(consentState) : null,
  };
}
