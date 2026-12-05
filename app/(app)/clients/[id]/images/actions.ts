"use server";

import { randomUUID } from "node:crypto";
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
import { sanitizeTreatmentImage } from "@/lib/images/treatment-image-sanitize";
import { TREATMENT_NOTE_MAX_LENGTH } from "./note-constants";
import { signTreatmentImageUrl } from "./sign-treatment-image";
import { dbErrorCode } from "@/lib/logging/error-class";
import { clientPortraitEnabled } from "@/lib/images/portrait-policy";

// PR #271. Practitioner-only secure treatment image actions.
//
// Security model (see migration 0092 header): PRIVATE bucket, no public URLs.
// Metadata reads/writes go through the RLS client (createClient) scoped to the
// resolved studio.id; the STORAGE plane (upload + createSignedUrl) goes through
// the SERVICE-ROLE client (createAdminClient) ONLY AFTER this action has
// (a) resolved the studio from the authenticated session and (b) verified the
// target client/row belongs to that studio. The studio.id is NEVER taken from
// client input, and a client-supplied storage path is NEVER signed.

export type ImageActionResult = { ok: true } | { ok: false; error: string };
// 0232: the upload result can also say the photo was stored but its
// capture-stage label was not saved (the photo stays UNLABELLED, never
// mislabelled; the practitioner sets it on the tile).
export type UploadImageResult = { ok: true; labelNotSaved?: true } | { ok: false; error: string };
export type SignedUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string };

// Codex P2 on #1951: the browser picks each file's image id once, at selection,
// and resends it on every retry. Only a canonical UUID is accepted; it becomes
// the image id and the last segment of the server-built, studio/client-scoped
// storage path, so it can never steer the path.
const UPLOAD_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type ExistingUpload = {
  client_id: string;
  session_id: string | null;
  session_block_id: string | null;
  deleted_at: string | null;
  // The photo's current Before/After label; null = unlabelled.
  capture_stage?: string | null;
};

// The row already recorded under this id IN THIS STUDIO, archived or not.
// Service-role read, scoped to the caller's studio like every query here; it
// must see archived rows so a retry can never touch an archived photo's object.
async function findUploadInStudio(
  admin: ReturnType<typeof createAdminClient>,
  studioId: string,
  id: string,
): Promise<ExistingUpload | null> {
  const { data, error } = await admin
    .from("treatment_images")
    .select("client_id, session_id, session_block_id, deleted_at, capture_stage")
    .eq("id", id)
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) throw new Error(`db_error:${dbErrorCode(error)}`);
  return (data as ExistingUpload | null) ?? null;
}

// The same photo, already stored: same client and visit context, not archived.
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

// 0232: apply the capture-stage label chosen at upload. Only a visit photo can
// carry one, and only "before" / "after" are sent. Returns true when the label
// was NOT saved: a failed label never fails the upload, the photo stays
// unlabelled and the result says so. Setting the same stage again is
// harmless, so a same-id retry re-attempts it rather than hiding a warning
// whose first response was lost.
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
): Promise<UploadImageResult> {
  // Auth first (may redirect/throw for non-practitioners); never wrapped so a
  // redirect propagates correctly.
  // `studio` is still needed for the storage path and the ops alerts; the
  // uploading practitioner is now derived by the command from auth.uid().
  const { studio } = await getCurrentPractitionerWithStudio();

  const clientId = String(formData.get("clientId") ?? "");
  const file = formData.get("file");
  if (!clientId || !(file instanceof File)) {
    return { ok: false, error: "Missing image or client." };
  }

  // PR #284: optional attach-at-upload context. The browser may submit a
  // session and/or session-block id, but these are NEVER trusted. They are
  // validated server-side below (session ∈ studio+client; block ∈ session+
  // studio) before being stored. Empty string → not attached.
  const requestedSessionId = String(formData.get("sessionId") ?? "").trim();
  const requestedSessionBlockId = String(
    formData.get("sessionBlockId") ?? "",
  ).trim();
  // Empty = a page from before upload ids; the server then mints one.
  const requestedUploadId = String(formData.get("uploadId") ?? "").trim();
  if (requestedUploadId && !UPLOAD_ID_RE.test(requestedUploadId)) {
    return { ok: false, error: "Could not upload the image." };
  }

  // Validate BEFORE any I/O. Server-authoritative MIME + size gate.
  const valid = validateTreatmentImageUpload({
    contentType: file.type,
    sizeBytes: file.size,
  });
  if (!valid.ok) return { ok: false, error: valid.error };

  try {
    const supabase = await createClient();
    // Ownership: the client must belong to the caller's studio (RLS-scoped).
    const { data: client, error: clientErr } = await supabase
      .from("clients")
      .select("id")
      .eq("studio_id", studio.id)
      .eq("id", clientId)
      .maybeSingle();
    if (clientErr) throw new Error(`db_error:${dbErrorCode(clientErr)}`);
    if (!client) return { ok: false, error: "Client not found." };

    // PR #284: resolve + VALIDATE the attach context server-side. The 0093
    // trigger is the structural DB backstop (it rejects a cross-tenant /
    // mismatched parent on insert), but we validate here too so a forged id
    // returns a clean generic error instead of a DB exception, and so only
    // proven-consistent ids are ever stored. Mirrors the trigger's predicates:
    //   * session (if any) must belong to this studio + client,
    //   * block (if any) must belong to the SAME session + studio (and a block
    //     can never be attached without its session).
    let sessionId: string | null = null;
    let sessionBlockId: string | null = null;
    if (requestedSessionBlockId) {
      // A block attach requires its session. Derive it from the block row so a
      // mismatched (block, session) pair cannot be stored even if both were
      // submitted.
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
      // If the form also sent a session id, it must match the block's session.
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

    // CONTENT validation + metadata strip (PR #277). Decodes the actual bytes
    // (never trusts file.type), rejects fake-MIME / SVG / HEIC / PDF / HTML /
    // corrupt data, and re-encodes WITHOUT EXIF/GPS/metadata. Everything below
    // uses the SANITIZED output: its content type drives the path/extension, its
    // bytes are what we upload, its length is the stored size. A normal user
    // mistake (wrong file) just returns the generic error, no ops alert.
    const inputBytes = Buffer.from(await file.arrayBuffer());
    // PR #292 defense-in-depth: the pre-buffer gate trusted the client-reported
    // file.size. Re-bound the ACTUAL buffered length (> 0 and <= 15 MB) on the
    // real bytes BEFORE any Sharp work (independent of file.size) reusing the
    // same single-source validator + constant + generic error strings.
    const bufferValid = validateTreatmentImageUpload({
      contentType: valid.contentType,
      sizeBytes: inputBytes.byteLength,
    });
    if (!bufferValid.ok) return { ok: false, error: bufferValid.error };

    const sanitized = await sanitizeTreatmentImage({
      bytes: inputBytes,
      declaredContentType: valid.contentType,
    });
    if (!sanitized.ok) return { ok: false, error: sanitized.error };

    // PR #292: cap the SANITIZED OUTPUT size before any storage work. The
    // re-encode is bounded by the 100 MP pixel limit, not by the 15 MB byte cap;
    // enforce the byte cap on the output too so a re-encode that grows past the
    // limit is never uploaded or recorded. Generic error, no provider detail.
    if (sanitized.bytes.byteLength > TREATMENT_IMAGE_MAX_BYTES) {
      return { ok: false, error: "Could not upload the image." };
    }

    // Studio-prefixed path built here; a client path is never trusted. The id
    // is the browser's validated upload id when sent (stable across retries),
    // else server-generated. Extension/content type come from the SANITIZED
    // output, not the upload.
    const id = requestedUploadId || randomUUID();
    const storagePath = buildTreatmentImagePath({
      studioId: studio.id,
      clientId,
      id,
      contentType: sanitized.contentType,
    });

    const admin = createAdminClient();
    const rawStage = String(formData.get("captureStage") ?? "");
    // A recorded photo: apply (or re-attempt) its label and report honestly.
    //
    // `recorded` is the row an earlier or overlapping attempt already recorded. Its label is replayed only while that photo is still
    // unlabelled, meaning the original labelling is still unapplied. A photo that already carries a label keeps it: the command overwrites
    // the current label, so replaying would silently undo a later Before/After correction (by this or another practitioner). A photo
    // cleared back to unlabelled cannot be told apart from one never labelled, and is labelled again.
    const finish = async (imageId: string, recorded?: ExistingUpload): Promise<UploadImageResult> => {
      const alreadyLabelled = recorded?.capture_stage != null;
      const labelNotSaved = alreadyLabelled
        ? false
        : await labelNotSavedAfter(supabase, { id: imageId, clientId, sessionId, rawStage });
      revalidatePath(`/clients/${clientId}/images`);
      return labelNotSaved ? { ok: true, labelNotSaved: true } : { ok: true };
    };
    // Same-id attempts can overlap (a disconnected attempt still running when
    // its retry starts), and storage and metadata cannot share a transaction.
    // So a recorded photo whose object is missing gets it back from these
    // sanitized bytes (the same picked file): an overlapping attempt's cleanup
    // can remove the object, but whichever attempt checks last restores it.
    // It reports whether the object is there: a refused restoring upload (a
    // transient storage error) must NOT read as success, or the browser drops
    // its retained file while the recorded photo has no image. Callers answer
    // a false with the same retryable failure as a refused first upload.
    const restoreFailed: UploadImageResult = { ok: false, error: "Could not store the image. Please retry." };
    const ensureObject = async (): Promise<boolean> => {
      const { data: present } = await admin.storage.from(TREATMENT_IMAGES_BUCKET).exists(storagePath);
      if (present) return true;
      const { error: restoreErr } = await admin.storage
        .from(TREATMENT_IMAGES_BUCKET)
        .upload(storagePath, sanitized.bytes, {
          contentType: sanitized.contentType,
          upsert: true,
        });
      return !restoreErr;
    };
    // Idempotent retry: a photo already recorded under this id for the same
    // client and visit is a success with nothing stored again. Any other row
    // under this id (another client, another visit, archived) is refused
    // before storage is touched.
    if (requestedUploadId) {
      const existing = await findUploadInStudio(admin, studio.id, id);
      if (existing) {
        if (!isSameUpload(existing, clientId, sessionId, sessionBlockId)) {
          return { ok: false, error: "Could not upload the image." };
        }
        if (!(await ensureObject())) return restoreFailed;
        return finish(id, existing);
      }
    }

    // STORAGE plane: service-role upload of the SANITIZED bytes to the private
    // bucket.
    let { error: upErr } = await admin.storage
      .from(TREATMENT_IMAGES_BUCKET)
      .upload(storagePath, sanitized.bytes, {
        contentType: sanitized.contentType,
        upsert: false,
      });
    // An earlier attempt with this id stored the object but died before its
    // row was recorded (no row was found above). Replace that unrecorded
    // object, so the retry ends with one object and one row.
    if (upErr && requestedUploadId && isStorageConflict(upErr)) {
      ({ error: upErr } = await admin.storage
        .from(TREATMENT_IMAGES_BUCKET)
        .upload(storagePath, sanitized.bytes, {
          contentType: sanitized.contentType,
          upsert: true,
        }));
    }
    if (upErr) {
      await recordOpsAlert({
        severity: "warning",
        event: "treatment_image_upload_failed",
        // PR #285: generic message: the event already says what failed, and a
        // raw storage error.message can carry a storage path / signed URL. The
        // central redactor in recordOpsAlert is the real backstop; this keeps
        // the alert clean at the source. The provider error code stays in the
        // structured server log, not the durable alert.
        message: "Treatment image upload to storage failed.",
        studioId: studio.id,
        clientId,
        route: "/clients/[id]/images",
        safeDetails: { imageId: id, bucket: TREATMENT_IMAGES_BUCKET },
      });
      return { ok: false, error: "Could not store the image. Please retry." };
    }

    // METADATA plane (L18 Phase 4): recorded through create_treatment_image_metadata
    // (migration 0168) on the AUTHENTICATED client. studio_id and uploaded_by are
    // no longer sent (the command derives both from auth.uid()) and it re-derives
    // the expected storage path from (studio, client, id) so a forged path cannot
    // point at another tenant's prefix.
    //
    // This is a SEPARATE plane from the storage upload above and the two cannot
    // share a transaction, so the compensating cleanup below stays exactly as it
    // was. Nothing here makes the upload atomic.
    const { error: insErr } = await supabase.rpc("create_treatment_image_metadata", {
      p_id: id,
      p_client_id: clientId,
      p_session_id: sessionId,
      p_session_block_id: sessionBlockId,
      p_storage_bucket: TREATMENT_IMAGES_BUCKET,
      p_storage_path: storagePath,
      p_original_filename: sanitizeFilename(file.name),
      p_content_type: sanitized.contentType,
      p_size_bytes: sanitized.bytes.length,
    });
    if (insErr && requestedUploadId) {
      // A concurrent attempt with the same id may have recorded the row first.
      // Its photo IS this object, so it must never be removed here.
      const winner = await findUploadInStudio(admin, studio.id, id);
      if (winner) {
        // Same client = same path; never write an object for another client's row.
        const restored = winner.client_id !== clientId || (await ensureObject());
        if (!isSameUpload(winner, clientId, sessionId, sessionBlockId)) {
          return { ok: false, error: "Could not upload the image." };
        }
        if (!restored) return restoreFailed;
        return finish(id, winner);
      }
    }
    if (insErr) {
      // Cleanup so a failed insert does not orphan the object. If the cleanup
      // itself fails, surface a CRITICAL alert (the object is now orphaned).
      const { error: rmErr } = await admin.storage
        .from(TREATMENT_IMAGES_BUCKET)
        .remove([storagePath]);
      // A same-id attempt may have recorded the photo while this cleanup ran.
      // Its row points at this path, so put the object back and never leave a
      // recorded photo without its image.
      if (requestedUploadId) {
        const recorded = await findUploadInStudio(admin, studio.id, id);
        if (recorded) {
          const restored = recorded.client_id !== clientId || (await ensureObject());
          if (isSameUpload(recorded, clientId, sessionId, sessionBlockId)) {
            return restored ? finish(id, recorded) : restoreFailed;
          }
          return { ok: false, error: "Could not upload the image." };
        }
      }
      await recordOpsAlert({
        severity: rmErr ? "critical" : "warning",
        event: rmErr
          ? "treatment_image_orphan_cleanup_failed"
          : "treatment_image_metadata_insert_failed",
        // PR #285: generic message (the event names the failure). A raw
        // Supabase error.message can carry the storage path / column data;
        // central redaction is the backstop.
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

    // An overlapping same-id attempt's cleanup may have removed the object
    // between this attempt's upload and its insert. Restore it.
    if (requestedUploadId && !(await ensureObject())) return restoreFailed;

    // PERF-IMG-03. The grid derivative is uploaded LAST, only once the metadata
    // insert has succeeded. That ordering is deliberate: the failure path above
    // rolls back by removing [storagePath], and writing the thumbnail before the
    // insert would create a second orphan class that rollback does not clean.
    // Uploading it after the record exists also makes failure inherently
    // non-fatal — the clinical image is already stored and recorded.
    //
    // A missing derivative is NOT an error and raises NO alert: the grid signs
    // the original instead, which is exactly the behaviour before this change.
    // storagePath here is server-constructed by buildTreatmentImagePath above,
    // so the derived key inherits that authority rather than any client input.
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
          // Swallowed on purpose. See above: the fallback is the original.
        }
      }
    }

    // 0232: an optional capture-stage label chosen at upload, applied right
    // after the photo is recorded (the accepted two-call shape). A failed label
    // NEVER fails the upload (labelNotSavedAfter).
    return finish(id);
  } catch {
    return { ok: false, error: "Could not upload the image." };
  }
}

// FETT photos (HON-43): `variant: "thumb"` re-mints the GRID derivative for a
// cell whose server-rendered URL expired before the lazy image was requested
// (60 s TTL). It goes through EXACTLY the same authorization as the original:
// the same studio-scoped, unarchived row read and the same
// validateTreatmentImagePath. The derivative key is then DERIVED from that
// validated path (validate first, derive second), never taken from input, and
// only after the original itself signed. A missing derivative is simply "not
// available"; the grid then falls back to the original variant. The preview
// modal never passes a variant, so it always gets the ORIGINAL.
export async function getTreatmentImageSignedUrlAction(input: {
  imageId: string;
  variant?: "original" | "thumb";
}): Promise<SignedUrlResult> {
  const { studio } = await getCurrentPractitionerWithStudio();
  // The signer is shared with the re-mint route (sign-treatment-image.ts); the
  // action keeps its studio scope, exactly as before.
  return signTreatmentImageUrl(studio.id, { imageId: input.imageId, variant: input.variant });
}

// PR #307: add / edit / clear the practitioner note under a treatment photo.
// Metadata-only UPDATE via the RLS client (createClient), no service-role, no
// storage/token/sanitizer touch. Scoped exactly like archiveTreatmentImageAction
// (id + studio_id + client_id + not-already-deleted, with a .select("id")
// row-affected check) so a same-studio cross-client write is a generic
// "not found". The 0093 integrity trigger freezes only identity columns, so a
// practitioner_note update passes. Errors are generic; nothing sensitive logged.
export async function updateTreatmentImageNoteAction(input: {
  imageId: string;
  clientId: string;
  note: string;
}): Promise<ImageActionResult> {
  // Auth gate only: the command derives the studio from auth.uid(). Keeping
  // this call preserves the existing unauthenticated/non-member behaviour.
  await getCurrentPractitionerWithStudio();
  try {
    const trimmed = typeof input.note === "string" ? input.note.trim() : "";
    if (trimmed.length > TREATMENT_NOTE_MAX_LENGTH) {
      return {
        ok: false,
        error: `Note is too long (max ${TREATMENT_NOTE_MAX_LENGTH} characters).`,
      };
    }
    // Whitespace-only clears the note (stored as NULL).
    const value = trimmed.length > 0 ? trimmed : null;

    const supabase = await createClient();
    // L18 Phase 4: the same scoping (id + studio + client + not archived) now
    // lives inside set_treatment_image_note (migration 0168). The studio is
    // derived from auth.uid() rather than supplied. A NULL return means no row
    // matched (missing, wrong client, or already archived) which stays a
    // generic "not found" so it never reveals another client's image.
    const { data, error } = await supabase.rpc("set_treatment_image_note", {
      p_image_id: input.imageId,
      p_client_id: input.clientId,
      p_note: value,
    });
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

export async function archiveTreatmentImageAction(input: {
  imageId: string;
  clientId: string;
}): Promise<ImageActionResult> {
  // Auth gate only: the command derives BOTH the studio and the archiving
  // practitioner from auth.uid().
  await getCurrentPractitionerWithStudio();
  try {
    const supabase = await createClient();
    // PR #287: archive must change exactly the CURRENT client's row. The
    // conditional UPDATE is scoped by id + studio_id + client_id + not-already-
    // deleted, and `.select("id")` proves a row was actually changed. Without
    // the client_id scope, a Client A route call with Client B's (same-studio)
    // image id would archive the wrong client's photo (RLS/0093 allow the
    // same-studio deleted_at flip); without the row-affected check, a
    // nonexistent / already-archived / wrong-client id would update zero rows
    // and still report success. A zero-row result is a generic "not found",
    // it never reveals whether another client's image exists.
    // L18 Phase 4: archive_treatment_image (migration 0168) keeps the exact
    // scoping and adds two things the direct write could not: deleted_at is
    // generated by the DATABASE and deleted_by is derived from auth.uid(), so an
    // archive cannot be attributed to another practitioner. Still SOFT only,
    // no row and no storage object is deleted. A NULL return is the generic
    // "not found" for missing / wrong-client / already-archived.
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

// FETT photos (HON-43), 0231: mark one of a client's own CLIENT-SCOPED photos
// as their identification portrait, or clear it with imageId=null. The command
// resolves the actor from auth.uid() per studio and the database refuses any
// photo that is not a current client photo of the same client, so this action
// only gates auth and maps the outcome. Errors stay generic: they never reveal
// whether another client's or studio's photo exists.
export async function setClientPortraitAction(input: {
  clientId: string;
  imageId: string | null;
  expectedImageId?: string | null;
}): Promise<ImageActionResult> {
  await getCurrentPractitionerWithStudio();
  // HELD: refuse before any RPC while portrait use is not enabled.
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

// FETT photos (HON-43), 0232: label a VISIT photo as taken before or after
// treatment, or clear the label with stage=null. The command resolves the actor
// from auth.uid() per studio and refuses a photo with no visit, so this action
// only gates auth, rejects any value but the two stages, and maps the outcome.
// A NULL return stays the generic "not found": it never reveals whether
// another client's or studio's photo exists.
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
    return { ok: true };
  } catch {
    return { ok: false, error: "Could not update the photo label." };
  }
}
