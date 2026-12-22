import Link from "next/link";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { appointmentEmailAddress } from "@/lib/booking/studio-location";
import { DESIGNS } from "@/lib/email/render/designs";
import { PREVIEW_SOURCES, previewSourceLabel, renderPreview, type PreviewSource } from "@/lib/email/render/preview";
import { isTemplateKey, TEMPLATE_KEYS, TEMPLATES, type TemplateKey } from "@/lib/email/render/registry";
import { emailTestMode, maskRecipient } from "@/lib/email/render/test-send";
import { DESIGN_KEYS, type DesignKey } from "@/lib/email/render/types";
import { studioClientContactEmail } from "@/lib/email/studio-identity";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { SendTestButton } from "./SendTestButton";

export const metadata = { title: "Email templates" };

type Search = Record<string, string | string[] | undefined>;

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

const PATH = "/settings/messages/email-templates";

export default async function EmailTemplatesPage({ searchParams }: { searchParams: Promise<Search> }) {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can preview and edit email templates.</OwnerOnlyNotice>;
  }
  const params = await searchParams;
  const rawTemplate = one(params.template);
  const templateKey: TemplateKey = isTemplateKey(rawTemplate) ? rawTemplate : "appointment_reminder";
  const rawDesign = one(params.design);
  const designKey: DesignKey = (DESIGN_KEYS as readonly string[]).includes(rawDesign ?? "") ? (rawDesign as DesignKey) : "hone_default";
  const rawSource = one(params.sample);
  const source: PreviewSource = (PREVIEW_SOURCES as readonly string[]).includes(rawSource ?? "") ? (rawSource as PreviewSource) : "studio";
  const mobile = one(params.view) === "mobile";

  const origin = getRequiredAppOrigin();
  const email = renderPreview({
    templateKey,
    designKey,
    source,
    studio: {
      name: studio.name,
      timezone: studio.timezone,
      address: appointmentEmailAddress(studio),
      contactEmail: studioClientContactEmail(studio),
    },
    test: false,
    assetOrigin: origin.startsWith("https://") ? origin : null,
  });
  const mode = emailTestMode(origin, process.env);

  const href = (patch: Record<string, string>) => {
    const q = new URLSearchParams({ template: templateKey, design: designKey, sample: source, view: mobile ? "mobile" : "desktop", ...patch });
    return `${PATH}?${q.toString()}`;
  };
  const chip = (active: boolean) =>
    `rounded-full border px-3 py-1 text-sm ${active ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900" : "border-neutral-300 text-neutral-700 hover:border-neutral-500 dark:border-neutral-700 dark:text-neutral-300"}`;

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Email templates" scope={STUDIO_WIDE_SCOPE}>
        Preview the new email designs with sample bookings. Your clients still receive your current emails. Nothing here changes what they receive.
      </SettingsViewHeading>

      <div className="flex flex-col gap-5">
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Email</legend>
          <div className="flex flex-wrap gap-2">
            {TEMPLATE_KEYS.map((k) => (
              <Link key={k} href={href({ template: k })} className={chip(k === templateKey)} aria-current={k === templateKey ? "page" : undefined}>
                {TEMPLATES[k].label}
              </Link>
            ))}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Starting design</legend>
          <div className="flex flex-wrap gap-2">
            {DESIGN_KEYS.map((k) => (
              <Link key={k} href={href({ design: k })} className={chip(k === designKey)} aria-current={k === designKey ? "page" : undefined} title={DESIGNS[k].description}>
                {DESIGNS[k].label}
              </Link>
            ))}
          </div>
        </fieldset>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Sample booking</legend>
          <div className="flex flex-wrap gap-2">
            {PREVIEW_SOURCES.map((k) => (
              <Link key={k} href={href({ sample: k })} className={chip(k === source)} aria-current={k === source ? "page" : undefined}>
                {previewSourceLabel(k)}
              </Link>
            ))}
          </div>
        </fieldset>
      </div>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 text-sm">
            <p className="text-neutral-500">From {studio.name} via Hone</p>
            <p className="font-medium [overflow-wrap:anywhere]">{email.subject}</p>
          </div>
          <div className="flex gap-2" role="group" aria-label="Preview size">
            <Link href={href({ view: "desktop" })} className={chip(!mobile)} aria-current={!mobile ? "page" : undefined}>Desktop</Link>
            <Link href={href({ view: "mobile" })} className={chip(mobile)} aria-current={mobile ? "page" : undefined}>Mobile</Link>
          </div>
        </div>
        <iframe
          title={`${TEMPLATES[templateKey].label} preview`}
          srcDoc={email.html}
          sandbox=""
          className="mx-auto h-[1100px] w-full rounded-lg border border-neutral-200 bg-white dark:border-neutral-800"
          style={{ maxWidth: mobile ? 390 : 680 }}
        />
        <p className="text-center text-xs text-neutral-500">Sample only. Buttons in the preview do not open anything.</p>
      </div>

      <SendTestButton
        templateKey={templateKey}
        designKey={designKey}
        source={source}
        recipients={mode.kind === "allowlist" ? mode.recipients.map(maskRecipient) : []}
        offReason={mode.kind === "off" ? mode.reason : null}
      />
    </section>
  );
}
