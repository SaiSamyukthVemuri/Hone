import { getRequiredAppOrigin } from "@/lib/app-origin";
import { appointmentEmailAddress } from "@/lib/booking/studio-location";
import { isTemplateKey, templateDesignIsUsed, type TemplateKey } from "@/lib/email/render/registry";
import { studioPostcareFacts } from "@/lib/email/render/preview";
import { emailTestMode, maskRecipient, qaSamplesEnabled } from "@/lib/email/render/test-send";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { authorName, versionWhen } from "@/lib/email/render/history";
import { EmailTemplatesNotSetUpError, loadBrandingHistory, loadStudioBranding, loadTemplateState, logoPublicUrl } from "@/lib/email/templates-store";
import { emailTemplatesActive } from "@/lib/messages/overview";
import { getPractitionersForStudio, requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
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

  const loaded = await Promise.all([
    loadStudioBranding(studio.id),
    loadTemplateState(studio.id, templateKey),
    loadBrandingHistory(studio.id),
    getPractitionersForStudio(studio.id),
  ]).catch((error: unknown) => {
    if (error instanceof EmailTemplatesNotSetUpError) return null;
    throw error;
  });
  if (!loaded) {
    return (
      <section className="flex flex-col gap-8">
        <SettingsViewHeading title="Email templates" scope={STUDIO_WIDE_SCOPE} />
        <p role="status" className="rounded-lg border border-line px-4 py-3 text-sm text-fg-muted">
          Email templates aren&apos;t available yet. Your clients still get Hone&apos;s current emails, and nothing about them has changed.
        </p>
      </section>
    );
  }
  const [branding, state, brandingVersions, team] = loaded;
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
        {!templateDesignIsUsed(templateKey)
          ? "Design the emails your clients get. Hone doesn't use the design you publish for this email yet, so nothing you publish here changes what clients get."
          : emailTemplatesActive(studio)
            ? "Design the emails your clients get. New emails are switched on for your studio, so clients get what you publish here."
            : "Design the emails your clients get. Your clients still receive your current emails until new emails are switched on for your studio, so nothing you publish here is sent yet."}
      </SettingsViewHeading>


      <TemplateEditor
        key={`${templateKey}:${state.draftVersion}:${state.publishedVersion}:${branding.revision}`}
        templateKey={templateKey}
        path={PATH}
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
        studio={{ name: studio.name, timezone: studio.timezone, address: appointmentEmailAddress(studio), contactEmail: studioClientContactEmail(studio), treatmentTime: studio.show_treatment_time_to_clients === true, postcare: studioPostcareFacts(studio) }}
        assetOrigin={origin.startsWith("https://") ? origin : null}
        testRecipients={mode.kind === "off" ? [] : mode.recipients.map(maskRecipient)}
        qaSamples={qaSamplesEnabled(origin, process.env)}
      />
    </section>
  );
}
