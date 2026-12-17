"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";
import { dbErrorCode } from "@/lib/logging/error-class";
import { parseBranding, parseTemplateContent } from "@/lib/email/render/parse";
import { renderPreview } from "@/lib/email/render/preview";
import { isTemplateKey, type TemplateKey } from "@/lib/email/render/registry";
import { SAMPLE_SCENARIO_KEYS } from "@/lib/email/render/sample-data";
import type { BrandingOverrides, TemplateContent } from "@/lib/email/render/types";

export type EditorResult = { ok: true } | { ok: false; reason: "not_owner" | "invalid" | "stale" | "failed" };

const PATH = "/settings/messages/email-templates";
// Constraint: 0506 signals a stale tab with HN409; PostgREST before v16 retries 40001 until the request is cut off.
const STALE_CODE = "HN409";
const version = (n: unknown, min = 0): n is number => Number.isSafeInteger(n) && (n as number) >= min;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Db = Awaited<ReturnType<typeof createClient>>;
const NOT_OWNER: EditorResult = { ok: false, reason: "not_owner" };

async function write(name: string, run: (db: Db) => PromiseLike<{ error: unknown }>, revalidate = true): Promise<EditorResult> {
  try {
    const { error } = await run(await createClient());
    if (error) {
      const code = dbErrorCode(error);
      console.error(JSON.stringify({ event: "email_template_write_failed", command: name, code }));
      if (code === STALE_CODE) return { ok: false, reason: "stale" };
      if (code === "42501") return NOT_OWNER;
      return { ok: false, reason: "failed" };
    }
    if (revalidate) revalidatePath(PATH, "layout");
    return { ok: true };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

function rendersEverywhere(templateKey: TemplateKey, content: TemplateContent, branding: BrandingOverrides | null): boolean {
  try {
    for (const source of SAMPLE_SCENARIO_KEYS) {
      renderPreview({
        templateKey,
        designKey: branding?.designKey ?? "hone_default",
        source,
        studio: { name: "Sample", timezone: "America/Toronto", address: null, contactEmail: null },
        test: false,
        assetOrigin: null,
        content,
        branding,
      });
    }
    return true;
  } catch {
    return false;
  }
}

// Constraint: no revalidation, so a refused wording save after this cannot remount the editor.
export async function saveBrandingAction(input: { expectedRevision: number; branding: unknown }): Promise<EditorResult | { ok: true; revision?: number }> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return NOT_OWNER;
  const branding = parseBranding(input?.branding);
  if (!version(input?.expectedRevision) || !branding) return { ok: false, reason: "invalid" };
  let revision: number | null = null;
  const r = await write("save_studio_email_branding", async (db) => {
    const current = await db.from("studio_email_branding").select("logo_path, draft_settings, draft_logo_path").eq("studio_id", studio.id).maybeSingle();
    if (current.error) return current;
    const row = current.data as { logo_path: string | null; draft_settings: unknown; draft_logo_path: string | null } | null;
    const saved = await db.rpc("save_studio_email_branding", {
      p_studio_id: studio.id,
      p_expected_revision: input.expectedRevision,
      p_settings: branding,
      p_logo_path: (row?.draft_settings != null ? row.draft_logo_path : row?.logo_path) ?? null,
    });
    const value = Number((saved.data as { revision?: unknown } | null)?.revision);
    if (!saved.error && Number.isSafeInteger(value)) revision = value;
    return saved;
  }, false);
  return r.ok && revision !== null ? { ok: true, revision } : r;
}

export async function saveTemplateDraftAction(input: {
  templateKey: string;
  expectedDraftVersion: number;
  expectedPublishedVersion: number;
  content: unknown;
  override: unknown;
}): Promise<EditorResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return NOT_OWNER;
  if (!isTemplateKey(input?.templateKey) || !version(input.expectedDraftVersion) || !version(input.expectedPublishedVersion)) return { ok: false, reason: "invalid" };
  const templateKey = input.templateKey;
  const content = parseTemplateContent(input.content, templateKey);
  const override = input.override == null ? null : parseBranding(input.override);
  if (!content || (input.override != null && !override) || !rendersEverywhere(templateKey, content, override)) {
    return { ok: false, reason: "invalid" };
  }
  return write("save_email_template_draft", (db) =>
    db.rpc("save_email_template_draft", {
      p_studio_id: studio.id,
      p_template_key: templateKey,
      p_expected_draft_version: input.expectedDraftVersion,
      p_expected_published_version: input.expectedPublishedVersion,
      p_content: content,
      p_branding_override: override,
    }),
  );
}

export async function publishTemplateDraftAction(input: { templateKey: string; draftVersion: number; publishedVersion: number; brandingRevision: number }): Promise<EditorResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return NOT_OWNER;
  if (!isTemplateKey(input?.templateKey) || !version(input.draftVersion) || !version(input.publishedVersion) || !version(input.brandingRevision)) return { ok: false, reason: "invalid" };
  return write("publish_email_template_draft", (db) =>
    db.rpc("publish_email_template_draft", {
      p_studio_id: studio.id,
      p_template_key: input.templateKey,
      p_expected_draft_version: input.draftVersion,
      p_expected_published_version: input.publishedVersion,
      p_expected_branding_revision: input.brandingRevision,
    }),
  );
}

export async function discardTemplateDraftAction(input: { templateKey: string; draftVersion: number; brandingRevision: number }): Promise<EditorResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return NOT_OWNER;
  if (!isTemplateKey(input?.templateKey) || !version(input.draftVersion) || !version(input.brandingRevision)) return { ok: false, reason: "invalid" };
  return write("discard_email_template_draft", (db) =>
    db.rpc("discard_email_template_draft", {
      p_studio_id: studio.id,
      p_template_key: input.templateKey,
      p_expected_draft_version: input.draftVersion,
      p_expected_branding_revision: input.brandingRevision,
    }),
  );
}

export async function restoreTemplateDefaultAction(input: { templateKey: string; publishedVersion: number }): Promise<EditorResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return NOT_OWNER;
  if (!isTemplateKey(input?.templateKey) || !version(input.publishedVersion)) return { ok: false, reason: "invalid" };
  return write("restore_email_template_default", (db) =>
    db.rpc("restore_email_template_default", {
      p_studio_id: studio.id,
      p_template_key: input.templateKey,
      p_expected_published_version: input.publishedVersion,
    }),
  );
}

export async function revertTemplateAction(input: { templateKey: string; versionId: string; publishedVersion: number }): Promise<EditorResult> {
  const { practitioner, studio } = await getCurrentPractitionerWithStudio();
  if (practitioner.role !== "owner") return NOT_OWNER;
  if (!isTemplateKey(input?.templateKey) || typeof input.versionId !== "string" || !UUID.test(input.versionId) || !version(input.publishedVersion)) {
    return { ok: false, reason: "invalid" };
  }
  return write("revert_email_template", (db) =>
    db.rpc("revert_email_template", {
      p_studio_id: studio.id,
      p_template_key: input.templateKey,
      p_version_id: input.versionId,
      p_expected_published_version: input.publishedVersion,
    }),
  );
}
