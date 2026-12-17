import Link from "next/link";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { appointmentEmailAddress } from "@/lib/booking/studio-location";
import { isTemplateKey, TEMPLATE_KEYS, TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";
import { emailTestMode, maskRecipient, qaSamplesEnabled } from "@/lib/email/render/test-send";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { authorName, versionWhen } from "@/lib/email/render/history";
import { loadBrandingHistory, loadStudioBranding, loadTemplateState, logoPublicUrl } from "@/lib/email/templates-store";
import { getPractitionersForStudio, requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { cx } from "@/components/ui/control-base";
import { TemplateEditor } from "./TemplateEditor";

export const metadata = { title: "Email templates" };

type Search = Record<string, string | string[] | undefined>;
const PATH = "/settings/messages/email-templates";

export default async function EmailTemplatesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can preview and edit email templates.</OwnerOnlyNotice>;
  }
  const raw = (await searchParams).template;
  const requested = Array.isArray(raw) ? raw[0] : raw;
  const templateKey: TemplateKey = isTemplateKey(requested) ? requested : "appointment_reminder";

  const [branding, state, brandingVersions, team] = await Promise.all([
    loadStudioBranding(studio.id),
    loadTemplateState(studio.id, templateKey),
    loadBrandingHistory(studio.id),
    getPractitionersForStudio(studio.id),
  ]);
  const history = state.history.map((h) => ({
    id: h.id,
    version: h.version,
    state: h.state,
    source: h.source,
    when: versionWhen(h.publishedAt ?? h.createdAt, studio.timezone),
    by: authorName(h.authorId, team),
  }));
  const brandingHistory = brandingVersions.map((b) => ({ revision: b.revision, when: versionWhen(b.publishedAt, studio.timezone), by: authorName(b.authorId, team) }));
  const origin = getRequiredAppOrigin();
  const mode = emailTestMode(origin, process.env);

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Email templates" scope={STUDIO_WIDE_SCOPE}>
        Design the emails your clients get. Your clients still receive your current emails until new emails are switched on for your studio, so
        nothing you publish here is sent yet.
      </SettingsViewHeading>

      <nav aria-label="Email" className="flex flex-wrap gap-2">
        {TEMPLATE_KEYS.map((k) => (
          <Link
            key={k}
            href={`${PATH}?template=${k}`}
            aria-current={k === templateKey ? "page" : undefined}
            className={cx("rounded-full border px-3 py-1.5 text-sm", k === templateKey ? "border-fg bg-fg text-surface" : "border-line hover:border-line-strong")}
          >
            {TEMPLATES[k].label}
          </Link>
        ))}
      </nav>
      <p className="-mt-5 text-sm text-fg-muted">{TEMPLATES[templateKey].description}</p>

      <TemplateEditor
        key={`${templateKey}:${state.draftVersion}:${state.publishedVersion}:${branding.revision}`}
        templateKey={templateKey}
        initialContent={state.content}
        draftVersion={state.draftVersion}
        publishedVersion={state.publishedVersion}
        publishedIsDefault={state.publishedIsDefault}
        unreadable={state.unreadable}
        history={history}
        brandingHistory={brandingHistory}
        brandingRevision={branding.revision}
        brandingHasDraft={branding.hasDraft}
        initialBranding={branding.branding}
        logoUrl={logoPublicUrl(branding.logoPath)}
        studio={{ name: studio.name, timezone: studio.timezone, address: appointmentEmailAddress(studio), contactEmail: studioClientContactEmail(studio) }}
        assetOrigin={origin.startsWith("https://") ? origin : null}
        testRecipients={mode.kind === "off" ? [] : mode.recipients.map(maskRecipient)}
        qaSamples={qaSamplesEnabled(origin, process.env)}
      />
    </section>
  );
}
