import "server-only";
import { createClient } from "@/lib/supabase/server";
import { isMissingRelationError } from "@/lib/supabase/missing-relation";
import { parseBranding, parseTemplateContent } from "@/lib/email/render/parse";
import { TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";
import type { BrandingOverrides, TemplateContent } from "@/lib/email/render/types";

const TEMPLATE_TABLES = ["studio_email_branding", "studio_email_template_versions", "studio_email_branding_versions"] as const;

export class EmailTemplatesNotSetUpError extends Error {}

function readFailure(error: unknown, message: string): Error {
  return TEMPLATE_TABLES.some((table) => isMissingRelationError(error, table)) ? new EmailTemplatesNotSetUpError(message) : new Error(message);
}

export type StoredBranding = { revision: number; branding: BrandingOverrides; logoPath: string | null; hasDraft: boolean };

export type TemplateVersionSummary = {
  id: string;
  version: number;
  state: "draft" | "published" | "superseded";
  source: "edit" | "restore_default" | "revert";
  createdAt: string;
  publishedAt: string | null;
  authorId: string | null;
};

export type BrandingVersionSummary = { revision: number; publishedAt: string; authorId: string | null };

export type TemplateState = {
  templateKey: TemplateKey;
  content: TemplateContent;
  override: BrandingOverrides | null;
  draftVersion: number;
  publishedVersion: number;
  publishedIsDefault: boolean;
  unreadable: boolean;
  history: TemplateVersionSummary[];
};

type VersionRow = {
  id: string;
  version: number;
  state: TemplateVersionSummary["state"];
  source: TemplateVersionSummary["source"];
  content: unknown;
  branding_override: unknown;
  created_at: string;
  published_at: string | null;
  created_by: string | null;
  published_by: string | null;
};

const LOGO_PATH = /^studio\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{16,64}\.(png|jpg)$/;

export function logoPublicUrl(path: string | null): string | null {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!path || !LOGO_PATH.test(path) || !base?.startsWith("https://")) return null;
  return `${base.replace(/\/+$/, "")}/storage/v1/object/public/studio-email-assets/${path}`;
}

export async function loadStudioBranding(studioId: string): Promise<StoredBranding> {
  const db = await createClient();
  const { data, error } = await db
    .from("studio_email_branding")
    .select("revision, settings, logo_path, draft_settings, draft_logo_path")
    .eq("studio_id", studioId)
    .maybeSingle();
  if (error) throw readFailure(error, "email branding read failed");
  if (!data) return { revision: 0, branding: {}, logoPath: null, hasDraft: false };
  const hasDraft = data.draft_settings != null;
  return {
    revision: Number(data.revision),
    branding: parseBranding(hasDraft ? data.draft_settings : data.settings) ?? {},
    logoPath: (hasDraft ? data.draft_logo_path : data.logo_path) ?? null,
    hasDraft,
  };
}

export async function loadTemplateState(studioId: string, templateKey: TemplateKey): Promise<TemplateState> {
  const db = await createClient();
  const columns = "id, version, state, source, content, branding_override, created_at, published_at, created_by, published_by";
  const [active, recent] = await Promise.all([
    db.from("studio_email_template_versions").select(columns).eq("studio_id", studioId).eq("template_key", templateKey).in("state", ["draft", "published"]),
    db.from("studio_email_template_versions").select(columns).eq("studio_id", studioId).eq("template_key", templateKey).order("version", { ascending: false }).limit(50),
  ]);
  if (active.error || recent.error) throw readFailure(active.error ?? recent.error, "email template read failed");
  const activeRows = (active.data ?? []) as VersionRow[];
  const rows = (recent.data ?? []) as VersionRow[];
  const draft = activeRows.find((r) => r.state === "draft") ?? null;
  const published = activeRows.find((r) => r.state === "published") ?? null;
  const open = draft ?? published;
  const parsed = open?.content == null ? null : parseTemplateContent(open.content, templateKey);
  return {
    templateKey,
    content: parsed ?? TEMPLATES[templateKey].defaultContent(),
    override: open?.branding_override == null ? null : parseBranding(open.branding_override),
    draftVersion: draft?.version ?? 0,
    publishedVersion: published?.version ?? 0,
    publishedIsDefault: !published || published.content == null,
    unreadable: open?.content != null && parsed === null,
    history: rows.map((r) => ({
      id: r.id,
      version: r.version,
      state: r.state,
      source: r.source,
      createdAt: r.created_at,
      publishedAt: r.published_at,
      authorId: r.published_by ?? r.created_by,
    })),
  };
}

export async function loadBrandingHistory(studioId: string): Promise<BrandingVersionSummary[]> {
  const db = await createClient();
  const { data, error } = await db
    .from("studio_email_branding_versions")
    .select("revision, published_at, published_by")
    .eq("studio_id", studioId)
    .order("revision", { ascending: false })
    .limit(10);
  if (error) throw readFailure(error, "email branding history read failed");
  return ((data ?? []) as { revision: number; published_at: string; published_by: string | null }[]).map((r) => ({
    revision: r.revision,
    publishedAt: r.published_at,
    authorId: r.published_by,
  }));
}
