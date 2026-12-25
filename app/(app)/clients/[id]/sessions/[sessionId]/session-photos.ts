import "server-only";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getSessionBlockAreasByBlockIds } from "@/lib/supabase/queries";
import {
  buildTreatmentImageThumbPath,
  TREATMENT_IMAGES_BUCKET,
  TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS,
  validateTreatmentImagePath,
} from "@/lib/images/treatment-images";
import { isMissingColumnError } from "@/lib/db/missing-column";
import type { SessionBlockAreaInput } from "../../images/photo-context";
import { photoAreaDescription, photoDetailsFromRow, type PhotoDetailsRow } from "../../images/photo-details";

const PHOTO_COLUMNS =
  "id, studio_id, client_id, storage_bucket, storage_path, session_block_id, practitioner_note, capture_stage, session_blocks ( primary_area, side, custom_area_detail )";
const DETAIL_COLUMNS = "photo_title, photo_area, photo_side";

export type SessionPhoto = {
  id: string;
  url: string;
  thumbUrl: string | null;
  title: string | null;
  areaLabel: string | null;
  note: string | null;
  captureStage: "before" | "after" | null;
};

type SessionPhotoRow = PhotoDetailsRow & {
  id: string;
  studio_id: string;
  client_id: string;
  storage_bucket: string;
  storage_path: string;
  session_block_id: string | null;
  session_blocks: SessionBlockAreaInput | SessionBlockAreaInput[];
};

export async function signedSessionPhotos(input: {
  studioId: string;
  clientId: string;
  sessionId: string;
}): Promise<SessionPhoto[]> {
  try {
    const supabase = await createClient();
    const read = (columns: string) => supabase
      .from("treatment_images")
      .select(columns)
      .eq("studio_id", input.studioId)
      .eq("client_id", input.clientId)
      .eq("session_id", input.sessionId)
      .is("deleted_at", null)
      .order("created_at", { ascending: true })
      .returns<SessionPhotoRow[]>();
    let { data: rows, error } = await read(`${PHOTO_COLUMNS}, ${DETAIL_COLUMNS}`);
    // Constraint: the visit's photos stay visible where 0490's columns do not exist.
    if (isMissingColumnError(error, "photo_title")) ({ data: rows, error } = await read(PHOTO_COLUMNS));
    if (error || !rows || rows.length === 0) return [];

    const areasByBlock = await getSessionBlockAreasByBlockIds(
      rows.map((r) => r.session_block_id).filter((x): x is string => Boolean(x)),
      input.studioId,
    );
    const admin = createAdminClient();
    const signed = await Promise.all(
      rows.map(async (r): Promise<SessionPhoto | null> => {
        const ok = validateTreatmentImagePath({
          expectedStudioId: input.studioId,
          rowStudioId: r.studio_id,
          rowClientId: r.client_id,
          storageBucket: r.storage_bucket,
          storagePath: r.storage_path,
        }).ok;
        if (!ok) return null;
        try {
          const { data } = await admin.storage
            .from(TREATMENT_IMAGES_BUCKET)
            .createSignedUrl(r.storage_path, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
          if (!data?.signedUrl) return null;
          let thumbUrl: string | null = null;
          const thumbPath = buildTreatmentImageThumbPath(r.storage_path);
          if (thumbPath) {
            try {
              const t = await admin.storage
                .from(TREATMENT_IMAGES_BUCKET)
                .createSignedUrl(thumbPath, TREATMENT_IMAGE_SIGNED_URL_TTL_SECONDS);
              thumbUrl = t.data?.signedUrl ?? null;
            } catch {
              thumbUrl = null;
            }
          }
          const rawBlock = Array.isArray(r.session_blocks)
            ? (r.session_blocks[0] ?? null)
            : (r.session_blocks ?? null);
          const block = (
            rawBlock
              ? {
                  ...rawBlock,
                  structured_areas: r.session_block_id
                    ? (areasByBlock.get(r.session_block_id) ?? [])
                    : [],
                }
              : null
          ) as SessionBlockAreaInput;
          const details = photoDetailsFromRow(r);
          return {
            id: r.id,
            url: data.signedUrl,
            thumbUrl,
            title: details.title || null,
            areaLabel: photoAreaDescription(details, r.session_block_id, block, { includeScope: true }),
            note: r.practitioner_note ?? null,
            captureStage:
              r.capture_stage === "before" || r.capture_stage === "after" ? r.capture_stage : null,
          };
        } catch {
          return null;
        }
      }),
    );
    return signed.filter((p): p is SessionPhoto => p !== null);
  } catch {
    return [];
  }
}
