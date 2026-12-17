import { resolveTheme } from "./designs";
import { parseBranding, parseTemplateContent } from "./parse";
import { renderEmail } from "./render";
import { TEMPLATES, type TemplateKey } from "./registry";
import { shapeForTemplate } from "./sample-data";
import type { BrandingOverrides, EmailData, RenderedEmail } from "./types";
import { withReference } from "@/lib/email/subject-reference";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { getRequiredAppOrigin } from "@/lib/app-origin";

export type PublishedSnapshot = {
  activated: boolean;
  version: number | null;
  content: unknown;
  override: unknown;
  branding: unknown;
  logoUrl: string | null;
};

export type SnapshotReader = (studioId: string, templateKey: TemplateKey) => Promise<PublishedSnapshot>;

export type FallbackReason = "inactive" | "read_failed" | "not_published" | "unreadable" | "render_failed";

export type ResolvedEmail = RenderedEmail & ({ source: "published"; version: number } | { source: "fallback"; reason: FallbackReason });

export type ResolveInput = {
  studioId: string;
  templateKey: TemplateKey;
  fallback: RenderedEmail;
  data: () => EmailData;
  subjectReference?: string | null;
  now?: Date;
  assetOrigin?: string | null;
  read?: SnapshotReader;
  pending?: Promise<SnapshotRead>;
};

export type SnapshotRead = { ok: true; snapshot: PublishedSnapshot } | { ok: false };

export const TEMPLATE_READ_TIMEOUT_MS = 2500;

export function startSnapshotRead(studioId: string, templateKey: TemplateKey, read: SnapshotReader = readPublishedSnapshot, timeoutMs = TEMPLATE_READ_TIMEOUT_MS): Promise<SnapshotRead> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const bounded = new Promise<SnapshotRead>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false }), timeoutMs);
  });
  const work = (async (): Promise<SnapshotRead> => ({ ok: true, snapshot: await read(studioId, templateKey) }))().catch((): SnapshotRead => ({ ok: false }));
  return Promise.race([work, bounded]).finally(() => clearTimeout(timer));
}

const INACTIVE: PublishedSnapshot = { activated: false, version: null, content: null, override: null, branding: null, logoUrl: null };

function fallback(input: Pick<ResolveInput, "templateKey" | "fallback">, reason: FallbackReason): ResolvedEmail {
  log(input.templateKey, "fallback", reason, null);
  return { ...input.fallback, source: "fallback", reason };
}

function log(templateKey: TemplateKey, source: "published" | "fallback", reason: FallbackReason | null, version: number | null) {
  console.info(JSON.stringify({ event: "email_template_resolved", templateKey, source, reason, version }));
}

export async function readPublishedSnapshot(studioId: string, templateKey: TemplateKey): Promise<PublishedSnapshot> {
  const db = createAdminClient();
  const studio = await db.from("studios").select("email_templates_activated_at").eq("id", studioId).maybeSingle();
  if (studio.error) throw new Error("activation read failed");
  if (!studio.data?.email_templates_activated_at) return INACTIVE;
  const [version, branding] = await Promise.all([
    db
      .from("studio_email_template_versions")
      .select("version, content, branding_override")
      .eq("studio_id", studioId)
      .eq("template_key", templateKey)
      .eq("state", "published")
      .maybeSingle(),
    db.from("studio_email_branding").select("settings, logo_path").eq("studio_id", studioId).maybeSingle(),
  ]);
  if (version.error || branding.error) throw new Error("published template read failed");
  const { logoPublicUrl } = await import("@/lib/email/templates-store");
  return {
    activated: true,
    version: version.data ? Number(version.data.version) : null,
    content: version.data?.content ?? null,
    override: version.data?.branding_override ?? null,
    branding: branding.data?.settings ?? null,
    logoUrl: logoPublicUrl(branding.data?.logo_path ?? null),
  };
}

export function deliveredAssetOrigin(): string | null {
  try {
    const origin = getRequiredAppOrigin();
    return origin.startsWith("https://") ? origin : null;
  } catch {
    return null;
  }
}

export async function resolveClientEmail(input: ResolveInput): Promise<ResolvedEmail> {
  const result = await (input.pending ?? startSnapshotRead(input.studioId, input.templateKey, input.read));
  return resolveClientEmailFromRead(input, result);
}

export function resolveClientEmailFromRead(input: Omit<ResolveInput, "pending" | "read" | "studioId">, result: SnapshotRead): ResolvedEmail {
  if (!result.ok) return fallback(input, "read_failed");
  const snapshot = result.snapshot;
  if (!snapshot.activated) return fallback(input, "inactive");
  if (snapshot.version === null || snapshot.content == null) return fallback(input, "not_published");
  const content = parseTemplateContent(snapshot.content, input.templateKey);
  if (!content) return fallback(input, "unreadable");
  try {
    const data = shapeForTemplate(TEMPLATES[input.templateKey], { ...input.data(), test: false });
    const global: BrandingOverrides = { ...(parseBranding(snapshot.branding) ?? {}), logoUrl: snapshot.logoUrl };
    const theme = resolveTheme({ studioName: data.studio.name, global, override: parseBranding(snapshot.override) });
    const rendered = renderEmail({ content, theme, data, now: input.now ?? new Date(), assetOrigin: input.assetOrigin === undefined ? deliveredAssetOrigin() : input.assetOrigin });
    const reference = input.subjectReference?.trim();
    log(input.templateKey, "published", null, snapshot.version);
    return { ...rendered, subject: reference ? withReference(rendered.subject, reference) : rendered.subject, source: "published", version: snapshot.version };
  } catch {
    return fallback(input, "render_failed");
  }
}
