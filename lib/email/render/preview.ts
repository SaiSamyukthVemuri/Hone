import { resolveTheme } from "./designs";
import { renderEmail } from "./render";
import { TEMPLATES, type TemplateKey } from "./registry";
import { sampleScenario, SAMPLE_SCENARIO_KEYS, type SampleScenarioKey } from "./sample-data";
import type { BrandingOverrides, DesignKey, EmailData, RenderedEmail, TemplateContent } from "./types";

export const PREVIEW_SOURCES = ["studio", ...SAMPLE_SCENARIO_KEYS] as const;
export type PreviewSource = (typeof PREVIEW_SOURCES)[number];

export type PreviewStudio = {
  name: string;
  timezone: string;
  address: string | null;
  contactEmail: string | null;
};

export function previewSourceLabel(source: PreviewSource): string {
  return source === "studio" ? "Your studio" : sampleScenario(source).label;
}

function studioData(studio: PreviewStudio, now: Date): EmailData {
  const base = sampleScenario("default", now).data;
  const a = base.appointment!;
  const actions = { ...base.actions };
  if (!studio.address) delete actions.directions;
  return {
    ...base,
    client: { firstName: "Jordan", fullName: "Jordan Sample" },
    appointment: { ...a, timeZone: studio.timezone, practitionerName: "Avery" },
    studio: { name: studio.name, phone: null, email: studio.contactEmail, website: null, address: studio.address },
    policy: null,
    actions,
  };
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
}): RenderedEmail {
  const now = input.now ?? new Date();
  const scenario = input.source === "studio" ? null : sampleScenario(input.source as SampleScenarioKey, now);
  const data = scenario ? scenario.data : studioData(input.studio, now);
  const theme = resolveTheme({
    studioName: data.studio.name,
    global: { ...(scenario?.branding ?? {}), designKey: input.designKey, ...(input.branding ?? {}), logoUrl: input.logoUrl ?? null },
    override: input.override ?? null,
  });
  return renderEmail({
    content: input.content ?? TEMPLATES[input.templateKey].defaultContent(),
    theme,
    data: { ...data, test: input.test },
    now,
    assetOrigin: input.assetOrigin,
  });
}
