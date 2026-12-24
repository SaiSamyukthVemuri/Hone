import type { TemplateKey } from "./registry";
import { createAdminClient } from "@/lib/supabase/admin-server";

export type PublishedSnapshot = {
  activated: boolean;
  version: number | null;
  content: unknown;
  override: unknown;
  branding: unknown;
  logoUrl: string | null;
};

type AdminReader = Pick<ReturnType<typeof createAdminClient>, "from">;

export const INACTIVE_SNAPSHOT: PublishedSnapshot = Object.freeze({ activated: false, version: null, content: null, override: null, branding: null, logoUrl: null });

export async function readPublishedSnapshot(studioId: string, templateKey: TemplateKey, db: AdminReader = createAdminClient()): Promise<PublishedSnapshot> {
  const studio = await db.from("studios").select("email_templates_activated_at").eq("id", studioId).maybeSingle();
  if (studio.error) throw new Error("activation read failed");
  if (!studio.data?.email_templates_activated_at) return INACTIVE_SNAPSHOT;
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
