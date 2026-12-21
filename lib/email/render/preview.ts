import { resolveTheme } from "./designs";
import { renderEmail } from "./render";
import { TEMPLATES, type TemplateKey } from "./registry";
import { sampleEmailData, sampleForTemplate, sampleScenario, SAMPLE_SCENARIO_KEYS, type SampleScenarioKey } from "./sample-data";
import type { BrandingOverrides, DesignKey, EmailData, PostcareFacts, RenderedEmail, TemplateContent } from "./types";
import { treatmentTimeSoFarLine } from "@/lib/treatment-time/format";

export const PREVIEW_SOURCES = ["studio", ...SAMPLE_SCENARIO_KEYS] as const;
export type PreviewSource = (typeof PREVIEW_SOURCES)[number];

export type PreviewStudio = {
  name: string;
  timezone: string;
  address: string | null;
  contactEmail: string | null;
  treatmentTime?: boolean;
  postcare?: PostcareFacts | null;
};

const TREATMENT_TIME_TEMPLATES: ReadonlySet<TemplateKey> = new Set(["booking_confirmation", "appointment_reminder"]);
const SAMPLE_TREATMENT_TIME = treatmentTimeSoFarLine({ sessionCount: 3, totalMinutes: 95 });

const blank = (v: string | null | undefined): string | null => (v?.trim() ? v : null);

export function studioPostcareFacts(studio: {
  postcare_aftercare_text?: string | null;
  postcare_warning_signs_text?: string | null;
  postcare_product_recommendations_text?: string | null;
  postcare_review_url?: string | null;
  postcare_review_prompt_text?: string | null;
}): PostcareFacts {
  return {
    aftercare: blank(studio.postcare_aftercare_text),
    warningSigns: blank(studio.postcare_warning_signs_text),
    products: blank(studio.postcare_product_recommendations_text),
    reviewUrl: blank(studio.postcare_review_url),
    reviewPrompt: blank(studio.postcare_review_prompt_text),
  };
}

export function previewSourceLabel(source: PreviewSource): string {
  return source === "studio" ? "Your studio" : sampleScenario(source).label;
}

function studioData(studio: PreviewStudio, now: Date): EmailData {
  const base = sampleEmailData({
    now, tz: studio.timezone, client: "Jordan", service: "Electrolysis", practitioner: "Avery", minutes: 30,
    studio: { name: studio.name, phone: null, email: studio.contactEmail, website: null, address: studio.address },
    policy: null, preparation: null, intake: false, portal: true,
  });
  return { ...base, client: { firstName: "Jordan", fullName: "Jordan Sample" }, postcare: studio.postcare ?? null };
}

export function renderPreview(input: {
  templateKey: TemplateKey;
  designKey: DesignKey;
  source: PreviewSource;
  studio: PreviewStudio;
  test: boolean;
  assetOrigin: string | null;
  now?: Date;
  content?: TemplateContent;
  branding?: BrandingOverrides | null;
  override?: BrandingOverrides | null;
  logoUrl?: string | null;
}): RenderedEmail & { senderName: string } {
  const now = input.now ?? new Date();
  const scenario = input.source === "studio" ? null : sampleScenario(input.source as SampleScenarioKey, now);
  const shaped = sampleForTemplate(TEMPLATES[input.templateKey], scenario ? scenario.data : studioData(input.studio, now), now);
  const data = !scenario && input.studio.treatmentTime === true && TREATMENT_TIME_TEMPLATES.has(input.templateKey) ? { ...shaped, treatmentTimeLine: SAMPLE_TREATMENT_TIME } : shaped;
  const theme = resolveTheme({
    studioName: data.studio.name,
    global: { ...(scenario?.branding ?? {}), designKey: input.designKey, ...(input.branding ?? {}), logoUrl: input.logoUrl ?? null },
    override: input.override ?? null,
  });
  const email = renderEmail({
    content: input.content ?? TEMPLATES[input.templateKey].defaultContent(),
    theme,
    data: { ...data, policy: null, appointment: TEMPLATES[input.templateKey].fields.includes("appointment.date") ? data.appointment : null, test: input.test },
    now,
    assetOrigin: input.assetOrigin,
  });
  return { ...email, senderName: theme.displayName };
}
