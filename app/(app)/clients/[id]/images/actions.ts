"use server";

import { hash } from "node:crypto";
import { SUBMISSION_REQUIRED, SUBMISSION_CONFLICT } from "@/lib/actions/submission";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { recordOpsAlert } from "@/lib/ops/alerts";
import {
  TREATMENT_IMAGES_BUCKET,
  TREATMENT_IMAGE_MAX_BYTES,
  validateTreatmentImageUpload,
  sanitizeFilename,
  buildTreatmentImagePath,
  buildTreatmentImageThumbPath,
  TREATMENT_IMAGE_THUMB_CACHE_CONTROL,
  TREATMENT_IMAGE_THUMB_CONTENT_TYPE,
} from "@/lib/images/treatment-images";
import type { UploadCallResult } from "@/lib/images/upload-batch";
import { TREATMENT_NOTE_MAX_LENGTH } from "./note-constants";
import { photoDetailsArgs, photoDetailsExpected, photoDetailsSentBefore, photoEditStart, photoPresentationDetails, type PhotoDetails, type PhotoDetailsRow } from "./photo-details";
import { signTreatmentImageUrl } from "./sign-treatment-image";
import { CHANGED_ELSEWHERE_MESSAGE, CHANGED_ELSEWHERE_RELOAD_MESSAGE, isChangedElsewhere } from "@/lib/sessions/changed-elsewhere";
import { dbErrorCode } from "@/lib/logging/error-class";
import { clientPortraitEnabled } from "@/lib/images/portrait-policy";

export type ImageActionResult = { ok: true } | { ok: false; error: string };
export type SignedUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type ExistingUpload = {
  uploaded_by: string;
  storage_path: string;
  client_id: string;
  session_id: string | null;
  session_block_id: string | null;
  deleted_at: string | null;
  capture_stage?: string | null;
};

async function findUploadInStudio(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
  id: string,
): Promise<ExistingUpload | null> {
  const { data, error } = await admin
    .from("treatment_images")
    .select("uploaded_by, storage_path, client_id, session_id, session_block_id, deleted_at, capture_stage")
    .eq("id", id)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  return (data as ExistingUpload | null) ?? null;
}

function isSameUpload(
  row: ExistingUpload,
  clientId: string,
  sessionId: string | null,
  sessionBlockId: string | null,
): boolean {
  return (
    row.deleted_at === null &&
    row.client_id === clientId &&
    row.session_id === sessionId &&
    row.session_block_id === sessionBlockId
  );
}

function isStorageConflict(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { statusCode?: unknown; status?: unknown; error?: unknown; message?: unknown };
  return (
    String(e.statusCode ?? e.status ?? "") === "409" ||
    /duplicate|already exists/i.test(`${String(e.error ?? "")} ${String(e.message ?? "")}`)
  );
}

async function labelNotSavedAfter(
  supabase: Awaited<ReturnType<typeof createClient>>,
  input: { id: string; clientId: string; sessionId: string | null; rawStage: string },
): Promise<boolean> {
  if (!input.sessionId || (input.rawStage !== "before" && input.rawStage !== "after")) return false;
  try {
    const { data: labelled, error: labelErr } = await supabase.rpc(
      "set_treatment_image_capture_stage",
      { p_image_id: input.id, p_client_id: input.clientId, p_stage: input.rawStage },
    );
    return Boolean(labelErr) || !labelled;
  } catch {
    return true;
  }
}

export async function uploadTreatmentImageAction(
  formData: FormData,
): Promise<UploadCallResult> {
  const { studio, practitioner } = await getCurrentPractitionerWithStudio();

  const clientId = String(formData.get("clientId") ?? "");
  const file = formData.get("file");
  if (!clientId || !(file instanceof File)) {
    return { ok: false, error: "Missing image or client." };
  }
  const details = photoDetailsArgs({
    title: formData.get("photoTitle"), note: formData.get("photoNote"), area: formData.get("photoArea"),
    side: formData.get("photoSide"), takenOn: formData.get("photoTakenOn"), kind: formData.get("photoKind"),
  });
  if (!details.data) return { ok: false, error: details.error };
  const hasDetails = Object.values(details.data).some((value) => value !== null);
  const sentDetails = hasDetails || formData.has("photoTitle") ? details.data : null;

  const requestedSessionId = String(formData.get("sessionId") ?? "").trim();
  const requestedSessionBlockId = String(
    formData.get("sessionBlockId") ?? "",
  ).trim();
  const uploadIds = formData.getAll("uploadId");
  if (uploadIds.length !== 1) return SUBMISSION_REQUIRED;
  const id = String(uploadIds[0]).trim();
  if (!UPLOAD_ID_RE.test(id)) {
    return { ok: false, error: "Could not upload the image." };
  }

  const valid = validateTreatmentImageUpload({
    contentType: file.type,
    sizeBytes: file.size,
  });
  if (!valid.ok) return { ok: false, error: valid.error };

  try {
    const supabase = await createClient();
    const { data: client, error: clientErr } = await supabase
      .from("clients")
      .select("id")
      .eq("studio_id", studio.id)
      .eq("id", clientId)
      .maybeSingle();
    if (clientErr) throw new Error(`db_error:${dbErrorCode(clientErr)}`);
    if (!client) return { ok: false, error: "Client not found." };

    let sessionId: string | null = null;
    let sessionBlockId: string | null = null;
    if (requestedSessionBlockId) {
      const { data: block, error: blockErr } = await supabase
        .from("session_blocks")
        .select("id, session_id, sessions!inner ( id, studio_id, client_id )")
        .eq("id", requestedSessionBlockId)
        .eq("studio_id", studio.id)
        .maybeSingle();
      if (blockErr) throw new Error(`db_error:${dbErrorCode(blockErr)}`);
      const parent = block
        ? (Array.isArray(block.sessions) ? block.sessions[0] : block.sessions)
        : null;
      if (
        !block ||
        !parent ||
        parent.studio_id !== studio.id ||
        parent.client_id !== clientId
      ) {
        return { ok: false, error: "That treatment area is not available for this client." };
      }
      if (requestedSessionId && requestedSessionId !== block.session_id) {
        return { ok: false, error: "That treatment area is not available for this client." };
      }
      sessionId = block.session_id;
      sessionBlockId = block.id;
    } else if (requestedSessionId) {
      const { data: session, error: sessErr } = await supabase
        .from("sessions")
        .select("id")
        .eq("id", requestedSessionId)
        .eq("studio_id", studio.id)
        .eq("client_id", clientId)
        .maybeSingle();
      if (sessErr) throw new Error(`db_error:${dbErrorCode(sessErr)}`);
      if (!session) {
        return { ok: false, error: "That session is not available for this client." };
      }
      sessionId = session.id;
    }

    const inputBytes = Buffer.from(await file.arrayBuffer());
    const bufferValid = validateTreatmentImageUpload({
      contentType: valid.contentType,
      sizeBytes: inputBytes.byteLength,
    });
    if (!bufferValid.ok) return { ok: false, error: bufferValid.error };

    const { sanitizeTreatmentImage } = await import("@/lib/images/treatment-image-sanitize");
    const sanitized = await sanitizeTreatmentImage({
      bytes: inputBytes,
      declaredContentType: valid.contentType,
    });
    if (!sanitized.ok) return { ok: false, error: sanitized.error };

    if (sanitized.bytes.byteLength > TREATMENT_IMAGE_MAX_BYTES) {
      return { ok: false, error: "Could not upload the image." };
    }

    const storagePath = buildTreatmentImagePath({
      studioId: studio.id,
      clientId,
      id,
      contentType: sanitized.contentType,
    });

    const admin = createAdminClient();
    const rawStage = formData.has("photoKind") ? "" : String(formData.get("captureStage") ?? "");
    const finish = async (imageId: string, recorded?: ExistingUpload): Promise<UploadCallResult> => {
      if (recorded && sentDetails) {
        const { data: stored, error: storeErr } = await supabase.rpc("set_treatment_image_details", {
          p_image_id: imageId, p_client_id: clientId, ...sentDetails,
          p_expected: photoDetailsSentBefore(formData.get("photoSentBefore")),
        });
        revalidatePath(`/clients/${clientId}/images`);
        return storeErr || !stored ? { ok: true, detailsNotSaved: true } : { ok: true };
      }
      const alreadyLabelled = recorded?.capture_stage != null;
      const labelNotSaved = alreadyLabelled || hasDetails
        ? false
        : await labelNotSavedAfter(supabase, { id: imageId, clientId, sessionId, rawStage });
      revalidatePath(`/clients/${clientId}/images`);
      return labelNotSaved ? { ok: true, labelNotSaved: true } : { ok: true };
    };
    const restoreFailed: UploadCallResult = { ok: false, error: "Could not store the image. Please retry." };
    const { data: receipt, error: reserveError } = await admin.rpc("reserve_treatment_image_upload", {
      p_studio: studio.id, p_actor: practitioner.id, p_image: id, p_client: clientId,
      p_session: sessionId, p_block: sessionBlockId, p_digest: hash("sha256", sanitized.bytes),
    });
    if (reserveError?.code === "HN409") return SUBMISSION_CONFLICT;
    if (reserveError || typeof receipt?.bound !== "boolean" || !("existing" in receipt)) return restoreFailed;
    const matches = (row: ExistingUpload) =>
      row.uploaded_by === practitioner.id && row.storage_path === storagePath &&
      isSameUpload(row, clientId, sessionId, sessionBlockId);

    // Constraint: A conflicting upload can precede its metadata. Never overwrite the winner.
    const checkStored = async (): Promise<UploadCallResult | null> => {
      const { data, error } = await admin.storage.from(TREATMENT_IMAGES_BUCKET).download(storagePath);
      if (error || !data) return restoreFailed;
      return Buffer.from(await data.arrayBuffer()).equals(sanitized.bytes) ? null : SUBMISSION_CONFLICT;
    };
    const ensureObject = async (replay: boolean): Promise<UploadCallResult | null> => {
      const { data: present, error } = await admin.storage.from(TREATMENT_IMAGES_BUCKET).exists(storagePath);
      if (present) return replay ? checkStored() : null;
      if (error && ![400, 404].includes(Number(error.status))) return restoreFailed;
      if (!receipt.bound) {
        return { ok: false, error: "The original photo is missing. Ask support to verify the file before restoring it." };
      }
      const { error: restoreErr } = await admin.storage
        .from(TREATMENT_IMAGES_BUCKET)
        .upload(storagePath, sanitized.bytes, {
          contentType: sanitized.contentType,
          upsert: false,
        });
      if (!restoreErr) return null;
      return isStorageConflict(restoreErr) ? checkStored() : restoreFailed;
    };
    const recover = async (existing: ExistingUpload): Promise<UploadCallResult> => {
      if (!matches(existing)) return SUBMISSION_CONFLICT;
      return (await ensureObject(true)) ?? finish(id, existing);
    };
    if (receipt.existing) return await recover(receipt.existing);
    if (!receipt.bound) return restoreFailed;

    const { error: storageError } = await admin.storage
      .from(TREATMENT_IMAGES_BUCKET)
      .upload(storagePath, sanitized.bytes, {
        contentType: sanitized.contentType,
        upsert: false,
      });
    const conflict = isStorageConflict(storageError);
    if (conflict) {
      const failure = await checkStored();
      if (failure) return failure;
    }
    const upErr = conflict ? null : storageError;
    if (upErr) {
      await recordOpsAlert({
        severity: "warning",
        event: "treatment_image_upload_failed",
        message: "Treatment image upload to storage failed.",
        studioId: studio.id,
        clientId,
        route: "/clients/[id]/images",
        safeDetails: { imageId: id, bucket: TREATMENT_IMAGES_BUCKET },
      });
      return { ok: false, error: "Could not store the image. Please retry." };
    }

    const metadata = {
      p_id: id,
      p_client_id: clientId,
      p_session_id: sessionId,
      p_session_block_id: sessionBlockId,
      p_storage_bucket: TREATMENT_IMAGES_BUCKET,
      p_storage_path: storagePath,
      p_original_filename: sanitizeFilename(file.name),
      p_content_type: sanitized.contentType,
      p_size_bytes: sanitized.bytes.length,
    };
    const { error: insErr } = hasDetails
      ? await supabase.rpc("create_treatment_image_with_details", { ...metadata, ...details.data })
      : await supabase.rpc("create_treatment_image_metadata", metadata);
    if (insErr) {
      const winner = await findUploadInStudio(admin, studio.id, id);
      if (winner) return await recover(winner);
      // Constraint: Only the original uploader may compensate a failed metadata insert.
      if (conflict) return restoreFailed;
      const { error: rmErr } = await admin.storage
        .from(TREATMENT_IMAGES_BUCKET)
        .remove([storagePath]);
      const recorded = await findUploadInStudio(admin, studio.id, id);
      if (recorded) return await recover(recorded);
      await recordOpsAlert({
        severity: rmErr ? "critical" : "warning",
        event: rmErr
          ? "treatment_image_orphan_cleanup_failed"
          : "treatment_image_metadata_insert_failed",
        message: rmErr
          ? "Treatment image orphan-object cleanup failed after a metadata insert failure."
          : "Treatment image metadata insert failed.",
        studioId: studio.id,
        clientId,
        route: "/clients/[id]/images",
        safeDetails: { imageId: id, bucket: TREATMENT_IMAGES_BUCKET },
      });
      return { ok: false, error: "Could not save the image. Please retry." };
    }

    const failure = await ensureObject(false);
    if (failure) return failure;

    if (sanitized.thumbBytes) {
      const thumbPath = buildTreatmentImageThumbPath(storagePath);
      if (thumbPath) {
        try {
          await admin.storage
            .from(TREATMENT_IMAGES_BUCKET)
            .upload(thumbPath, sanitized.thumbBytes, {
              contentType: TREATMENT_IMAGE_THUMB_CONTENT_TYPE,
              cacheControl: TREATMENT_IMAGE_THUMB_CACHE_CONTROL,
              upsert: false,
            });
        } catch {
        }
      }
    }

    return finish(id);
  } catch {
    return { ok: false, error: "Could not upload the image." };
  }
}

export async function getTreatmentImageSignedUrlAction(input: {
  imageId: string;
  variant?: "original" | "thumb";
}): Promise<SignedUrlResult> {
  const { studio } = await getCurrentPractitionerWithStudio();
  return signTreatmentImageUrl(studio.id, { imageId: input.imageId, variant: input.variant });
}

export type ImageNoteResult = ImageActionResult | { ok: false; error: string; code: "stale"; latest: string };

export async function updateTreatmentImageNoteAction(input: {
  imageId: string;
  clientId: string;
  note: string;
  expectedNote: string | null;
}): Promise<ImageNoteResult> {
  await getCurrentPractitionerWithStudio();
  try {
    const trimmed = typeof input.note === "string" ? input.note.trim() : "";
    if (trimmed.length > TREATMENT_NOTE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Note is too long (max ${TREATMENT_NOTE_MAX_LENGTH} characters).`,
      };
    }
    const value = trimmed.length > 0 ? trimmed : null;

    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_treatment_image_note", {
      p_image_id: input.imageId,
      p_client_id: input.clientId,
      p_note: value,
      p_expected_note: input.expectedNote,
    });
    if (isChangedElsewhere(error)) {
      const { data: latest, error: latestError } = await supabase
        .from("treatment_images")
        .select("practitioner_note")
        .eq("id", input.imageId)
        .maybeSingle();
      if (latestError || !latest) return { ok: false, error: CHANGED_ELSEWHERE_RELOAD_MESSAGE };
      return { ok: false, code: "stale", error: CHANGED_ELSEWHERE_MESSAGE, latest: (latest.practitioner_note as string | null) ?? "" };
    }
    if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
    if (!data) {
      return { ok: false, error: "Treatment photo not found." };
    }
    revalidatePath(`/clients/${input.clientId}/images`);
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not save the note. Please try again." };
  }
}

export type ImageDetailsResult = ImageActionResult | { ok: false; error: string; code: "stale"; latest: PhotoDetails };

export async function updateTreatmentImageDetailsAction(input: {
  imageId: string;
  clientId: string;
  details: PhotoDetails;
  started: PhotoDetails;
}): Promise<ImageDetailsResult> {
  await getCurrentPractitionerWithStudio();
  const details = photoDetailsArgs(input.details);
  if (!details.data) return { ok: false, error: details.error };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_treatment_image_details", {
      p_image_id: input.imageId, p_client_id: input.clientId, ...details.data,
      p_expected: photoDetailsExpected(input.started),
    });
    if (isChangedElsewhere(error)) {
      const { data: latest, error: latestError } = await supabase
        .from("treatment_images")
        .select("practitioner_note, capture_stage, photo_title, photo_area, photo_side, photo_taken_on, gallery_stage, treatment_photo_gallery_details ( photo_title, gallery_note, photo_area, photo_side, photo_taken_on, gallery_stage ), sessions ( record_status )")
        .eq("id", input.imageId)
        .eq("client_id", input.clientId)
        .is("deleted_at", null)
        .maybeSingle<PhotoDetailsRow & { sessions: { record_status: string | null } | { record_status: string | null }[] | null }>();
      if (latestError || !latest) return { ok: false, error: CHANGED_ELSEWHERE_RELOAD_MESSAGE };
      const session = Array.isArray(latest.sessions) ? latest.sessions[0] : latest.sessions;
      return { ok: false, code: "stale", error: CHANGED_ELSEWHERE_MESSAGE, latest: photoEditStart(photoPresentationDetails(latest, session?.record_status)) };
    }
    if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
    if (!data) return { ok: false, error: "This photo cannot be edited." };
    revalidatePath(`/clients/${input.clientId}`);
    revalidatePath(`/clients/${input.clientId}/images`);
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not save photo details. Please try again." };
  }
}

export async function archiveTreatmentImageAction(input: {
  imageId: string;
  clientId: string;
}): Promise<ImageActionResult> {
  await getCurrentPractitionerWithStudio();
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("archive_treatment_image", {
      p_image_id: input.imageId,
      p_client_id: input.clientId,
    });
    if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
    if (!data) {
      return { ok: false, error: "Treatment photo not found." };
    }
    revalidatePath(`/clients/${input.clientId}/images`);
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not archive the image." };
  }
}

export async function setClientPortraitAction(input: {
  clientId: string;
  imageId: string | null;
  expectedImageId?: string | null;
}): Promise<ImageActionResult> {
  await getCurrentPractitionerWithStudio();
  if (!clientPortraitEnabled()) {
    return { ok: false, error: "ID photos are not available." };
  }
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("set_client_portrait", {
      p_client_id: input.clientId,
      p_image_id: input.imageId,
      p_expected_image_id: input.expectedImageId ?? null,
    });
    if (error) {
      if (error.code === "P0231") {
        return { ok: false, error: "The ID photo changed. Reload and try again." };
      }
      return { ok: false, error: "Could not update the ID photo." };
    }
    revalidatePath(`/clients/${input.clientId}/images`);
    revalidatePath(`/clients/${input.clientId}`);
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not update the ID photo." };
  }
}

export type TreatmentImageCaptureStage = "before" | "after";

export async function setTreatmentImageCaptureStageAction(input: {
  imageId: string;
  clientId: string;
  stage: TreatmentImageCaptureStage | null;
}): Promise<ImageActionResult> {
  await getCurrentPractitionerWithStudio();
  if (input.stage !== null && input.stage !== "before" && input.stage !== "after") {
    return { ok: false, error: "Choose before or after." };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("set_treatment_image_capture_stage", {
      p_image_id: input.imageId,
      p_client_id: input.clientId,
      p_stage: input.stage,
    });
    if (error) {
      return { ok: false, error: "Could not update the photo label." };
    }
    if (!data) {
      return { ok: false, error: "Treatment photo not found." };
    }
    revalidatePath(`/clients/${input.clientId}/images`);
    revalidatePath(`/clients/${input.clientId}`);
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not update the photo label." };
  }
}
