"use server";

import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";

// Constraint: 0506 signals a stale tab with HN409; PostgREST before v16 retries 40001 until the request is cut off.
const STALE_CODE = "HN409";

export type LogoResult = { ok: true } | { ok: false; reason: "not_owner" | "invalid" | "too_large" | "stale" | "failed" };

const BUCKET = "studio-email-assets";
const MAX_BYTES = 1024 * 1024;
const PATH = "/settings/messages/email-templates";

function imageKind(bytes: Uint8Array): "png" | "jpg" | null {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (png.every((b, i) => bytes[i] === b)) return "png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  return null;
}

type BrandingRow = { settings: unknown; logo_path: string | null; draft_settings: unknown; draft_logo_path: string | null };

async function saveLogoPath(studioId: string, expectedRevision: number, logoPath: string | null): Promise<{ result: LogoResult; previous: string | null }> {
  const db = await createClient();
  const current = await db.from("studio_email_branding").select("settings, logo_path, draft_settings, draft_logo_path").eq("studio_id", studioId).maybeSingle();
  if (current.error) return { result: { ok: false, reason: "failed" }, previous: null };
  const row = current.data as BrandingRow | null;
  const hasDraft = row?.draft_settings != null;
  const { error } = await db.rpc("save_studio_email_branding", {
    p_studio_id: studioId,
    p_expected_revision: expectedRevision,
    p_settings: (hasDraft ? row?.draft_settings : row?.settings) ?? {},
    p_logo_path: logoPath,
  });
  if (error) {
    const code = dbErrorCode(error);
    console.error(JSON.stringify({ event: "email_logo_save_failed", code }));
    return { result: { ok: false, reason: code === STALE_CODE ? "stale" : code === "42501" ? "not_owner" : "failed" }, previous: null };
  }
  const unpublishedDraftLogo = hasDraft && row?.draft_logo_path && row.draft_logo_path !== row.logo_path ? row.draft_logo_path : null;
  if (!unpublishedDraftLogo) return { result: { ok: true }, previous: null };
  const history = await db.from("studio_email_branding_versions").select("revision").eq("studio_id", studioId).eq("logo_path", unpublishedDraftLogo).limit(1);
  return { result: { ok: true }, previous: history.error || (history.data ?? []).length > 0 ? null : unpublishedDraftLogo };
}

async function removeStored(path: string | null, studioId: string): Promise<void> {
  if (!path || !path.startsWith(`studio/${studioId}/`)) return;
  const { error } = await createAdminClient().storage.from(BUCKET).remove([path]);
  if (error) console.error(JSON.stringify({ event: "email_logo_cleanup_failed" }));
}

export async function uploadEmailLogoAction(form: FormData): Promise<LogoResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, reason: "not_owner" };
  const expectedRevision = Number(form.get("expectedRevision"));
  const file = form.get("logo");
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !(file instanceof Blob)) return { ok: false, reason: "invalid" };
  if (file.size > MAX_BYTES) return { ok: false, reason: "too_large" };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = imageKind(bytes);
  if (!kind) return { ok: false, reason: "invalid" };

  const path = `studio/${studio.id}/${randomBytes(18).toString("base64url")}.${kind}`;
  const storage = createAdminClient().storage.from(BUCKET);
  const uploaded = await storage.upload(path, bytes, { contentType: kind === "png" ? "image/png" : "image/jpeg", upsert: false });
  if (uploaded.error) {
    console.error(JSON.stringify({ event: "email_logo_upload_failed" }));
    return { ok: false, reason: "failed" };
  }
  const { result, previous } = await saveLogoPath(studio.id, expectedRevision, path);
  if (!result.ok) {
    await removeStored(path, studio.id);
    return result;
  }
  await removeStored(previous, studio.id);
  revalidatePath(PATH, "layout");
  return result;
}

export async function removeEmailLogoAction(input: { expectedRevision: number }): Promise<LogoResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return { ok: false, reason: "not_owner" };
  if (!Number.isSafeInteger(input?.expectedRevision) || input.expectedRevision < 1) return { ok: false, reason: "invalid" };
  const { result, previous } = await saveLogoPath(studio.id, input.expectedRevision, null);
  if (!result.ok) return result;
  await removeStored(previous, studio.id);
  revalidatePath(PATH, "layout");
  return result;
}
