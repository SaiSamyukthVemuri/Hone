import type { ProfileTab } from "@/lib/clients/profile-tabs";
import { getPhotoConsentStateForClient } from "@/lib/consent/queries";
import { photoConsentSummary, type PhotoConsentSummary } from "@/lib/consent/signed-record";
import { dbErrorCode } from "@/lib/logging/error-class";
import { getSessionBlockAreasByBlockIds } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { localDateString } from "@/lib/booking/tz";
import { loadPhotoSessions } from "../../images/photo-sessions";
import { type SessionAttachOption } from "../../images/PhotoUploadForm";
import { formatStudioDate } from "@/lib/clients/last-visit";
import { signTreatmentImageUrl } from "../../images/sign-treatment-image";
import { treatmentPhotoAreaLabel, type SessionBlockAreaInput } from "../../images/photo-context";
import { photoAreaDescription, photoPresentationDetails, type HistoricalPhotoDetails, type PhotoDetails, type PhotoDetailsRow } from "../../images/photo-details";

export const PHOTOS_TAB_LIMIT = 24;

export type PhotoStage = "before" | "after" | "other" | null;

export type ProfilePhoto = {
  id: string;
  captureStage: PhotoStage;
  takenAt: string;
  day: string;
  sessionId: string | null;
  sessionDateLabel?: string;
  visitPhoto: boolean;
  details: PhotoDetails;
  history: HistoricalPhotoDetails | null;
  dateLabel: string;
  areaLabel: string | null;
  note: string | null;
  previewUrl: string | null;
  thumbUrl: string | null;
};

export type PhotosTabData = {
  photos: ProfilePhoto[];
  sessionOptions: SessionAttachOption[];
  sessionScope: string | null;
  more: boolean;
  consent: PhotoConsentSummary | null;
};

type MetaRow = PhotoDetailsRow & {
  id: string;
  created_at: string;
  session_block_id: string | null;
  session_id: string | null;
  practitioner_note: string | null;
  capture_stage: "before" | "after" | null;
  sessions: { started_at: string; record_status: string | null } | { started_at: string; record_status: string | null }[] | null;
  session_blocks: SessionBlockAreaInput | SessionBlockAreaInput[];
};

export async function loadPhotosTabData(args: {
  activeTab: ProfileTab;
  studioId: string;
  clientId: string;
  timeZone: string;
  photoSession?: string;
}): Promise<PhotosTabData | null> {
  if (args.activeTab !== "photos") return null;
  const { studioId, clientId } = args;
  const supabase = await createClient();
  const sessionScope = typeof args.photoSession === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(args.photoSession)
    ? args.photoSession.toLowerCase() : null;
  let query = supabase
    .from("treatment_images")
    .select(
      "id, created_at, session_id, session_block_id, practitioner_note, capture_stage, photo_title, photo_area, photo_side, photo_taken_on, gallery_stage, treatment_photo_gallery_details ( photo_title, gallery_note, photo_area, photo_side, photo_taken_on, gallery_stage ), sessions ( started_at, record_status ), session_blocks ( primary_area, side, custom_area_detail )",
    )
    .eq("studio_id", studioId)
    .eq("client_id", clientId)
    .is("deleted_at", null);
  if (sessionScope) query = query.eq("session_id", sessionScope);
  const [{ data, error }, sessionOptions, consentState] = await Promise.all([
    query.order("created_at", { ascending: false })
    .limit(PHOTOS_TAB_LIMIT + 1),
    loadPhotoSessions(supabase, studioId, clientId),
    getPhotoConsentStateForClient(studioId, clientId),
  ]);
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
      const { details, history } = photoPresentationDetails(m, session?.record_status);
      const fallbackAt = session?.started_at ?? m.created_at;
      const takenAt = details.takenOn || fallbackAt;
      return {
        id: m.id,
        day: details.takenOn || localDateString(new Date(fallbackAt), args.timeZone),
        sessionId: m.session_id,
        sessionDateLabel: session ? formatStudioDate(session.started_at, args.timeZone) : undefined,
        visitPhoto: m.session_id !== null && session !== null && session.record_status !== "finalized" && session.record_status !== "void",
        details,
        history,
        captureStage: details.kind || null,
        takenAt,
        dateLabel: details.takenOn ? formatStudioDate(`${details.takenOn}T00:00:00Z`, "UTC") : formatStudioDate(fallbackAt, args.timeZone),
        areaLabel: photoAreaDescription(details, area ? area.replace(/^Treatment area: /, "") : null),
        note: details.note || history?.note || null,
        previewUrl: original.ok ? original.url : null,
        thumbUrl: thumb && thumb.ok ? thumb.url : null,
      };
    }),
  );
  return {
    photos,
    sessionOptions,
    sessionScope,
    more: (data ?? []).length > PHOTOS_TAB_LIMIT,
    consent: consentState ? photoConsentSummary(consentState) : null,
  };
}
