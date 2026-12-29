import type { Metadata } from "next";
import Link from "next/link";
import { SafeAnalytics } from "./_components/SafeAnalytics";
import { SkipLink } from "./_components/marketing/SkipLink";
import { isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";
import { SiteHeader } from "./_components/marketing/SiteHeader";
import { SiteFooter } from "./_components/marketing/SiteFooter";
import {
  MarketingSurface,
  Container,
  Section,
  Eyebrow,
  Display,
  Title,
  Subtitle,
  Lede,
  CTAButton,
} from "./_components/marketing/primitives";
import { WorkflowGrid, FeatureMatrix } from "./_components/marketing/sections";
import { JsonLd } from "./_components/marketing/JsonLd";
import { organizationLd, webSiteLd, softwareApplicationLd } from "@/lib/marketing/jsonld";
import { ProductFilm } from "./_components/marketing/ProductFilm";
import { TreatmentMemoryPanel } from "./_components/marketing/visuals/TreatmentMemoryPanel";
import { SessionRecordPreview } from "./_components/marketing/visuals/SessionRecordPreview";
import { CalendarPreview } from "./_components/marketing/visuals/CalendarPreview";
import {
  POSITIONING,
  WALKTHROUGH,
  PRICING_PLANS,
  PAYMENT_QUALIFIER,
  PLUS_TAX,
  ANALYTICS_EVENTS,
} from "@/lib/marketing/content";
import { marketingMetadata } from "@/lib/marketing/metadata";

export const metadata: Metadata = marketingMetadata("/");

const WORKFLOW_STEPS: { n: string; title: string; body: string }[] = [
  { n: "01", title: "Booking", body: "Clients book online from your studio's booking page, and the appointment lands on your calendar." },
  { n: "02", title: "Intake", body: "Clients complete a health history before the visit, and answers such as a pacemaker or an EpiPen are flagged for you to review." },
  { n: "03", title: "Consent", body: "Hone keeps the exact text each client signed, with their signature and the time." },
  { n: "04", title: "Treatment", body: "You chart areas, settings, probe and lot at the point of care." },
  { n: "05", title: "Follow-up", body: "Aftercare and your note for next time come back at the next visit." },
  { n: "06", title: "Payment", body: `Take payment at the session, keep a card on file and issue refunds. ${PAYMENT_QUALIFIER}` },
];

const RECORD_LINES: string[] = [
  "Probe lots are recorded on each treatment and linked to your inventory.",
  "Sterile items and disinfectants are logged with their expiry dates.",
  "A corrected clinical note is saved as a new revision, and the original stays readable.",
  "Hone flags gaps such as a missing probe lot, aftercare not marked or a completed appointment not yet charted.",
];

const OWNERSHIP: { title: string; body: string }[] = [
  {
    title: "Export your records as CSV, on every plan",
    body: "Clients, sessions, charting, appointments, treatment plans and record-keeping logs. The export page lists what it does and does not yet include.",
  },
  {
    title: "Each studio's records are kept apart",
    body: "Hone separates each studio's records from every other studio's in the database itself.",
  },
  {
    title: "Treatment photos stay private",
    body: "Photos are stored privately for your studio, with location and camera data removed on upload. They open only through links that expire within a minute.",
  },
  {
    title: "No AI training on your records",
    body: "Hone does not train AI models on practitioner or client records. The checks that flag record gaps follow fixed rules and use no AI.",
  },
  {
    title: "Imported history stays labelled",
    body: "History brought over from paper or another system keeps an imported label, separate from what you chart in Hone.",
  },
  {
    title: "No setup fee, and you can cancel anytime",
    body: "If you leave, the CSV export described above is what you take with you.",
  },
];

export default function HomePage() {
  const selfServe = isSelfServeCheckoutEnabled(process.env);
  return (
    <MarketingSurface>
      <SkipLink />
      <SiteHeader cta={false} />
      <main id="main-content" className="scroll-mt-16">

        <Container className="grid gap-x-[clamp(2.5rem,6vw,6.5rem)] gap-y-5 pb-[clamp(1.25rem,1rem+0.75vw,1.75rem)] pt-[clamp(1.25rem,0.75rem+1.25vw,2rem)] lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)] lg:items-end">
          <div>
            <Eyebrow>{POSITIONING.heroEyebrow}</Eyebrow>
            <Display className="mt-2.5">{POSITIONING.heroH1}</Display>
          </div>
          <div>
            <Lede>{POSITIONING.heroSub}</Lede>
            <CTAButton
              href={selfServe ? "/pricing" : WALKTHROUGH.href}
              event={ANALYTICS_EVENTS.primaryCtaClick}
              className="mt-5 max-sm:w-full"
            >
              {selfServe ? "Try Hone" : WALKTHROUGH.primaryLabel}
            </CTAButton>
          </div>
        </Container>

        <Section tone="band" className="mk-film-rise !pt-0">
          <Container>
            <ProductFilm autoplay bleed framed />
            <div className="mt-[clamp(1.75rem,1rem+2vw,3rem)] max-w-[44rem]">
              <Title className="text-paper">Before the client sits down</Title>
              <Lede onBand className="mt-4">
                Review the last treatment, check the settings used and chart today&rsquo;s
                session.
              </Lede>
              <Link
                href={WALKTHROUGH.secondaryHref}
                data-event={ANALYTICS_EVENTS.featureCtaClick}
                className="mt-3 inline-flex min-h-11 items-center text-[0.9375rem] font-medium text-paper underline decoration-[color:var(--color-onband-muted)] underline-offset-[6px] hover:decoration-paper focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-paper)]"
              >
                {WALKTHROUGH.secondaryLabel}
              </Link>
            </div>
          </Container>
        </Section>

        <Section tone="paper">
          <Container className="grid items-center gap-[clamp(2rem,4vw,4.5rem)] lg:grid-cols-[1.02fr_0.98fr]">
            <div>
              <Title className="max-w-[15ch]">Every area keeps its own history</Title>
              <p className="mt-5 max-w-[38ch] text-[1.1875rem] leading-[1.4] text-ink sm:text-[1.25rem]">
                Upper lip, chin, neck and brows each keep their own record.
              </p>
              <Lede className="mt-4 max-w-[46ch]">
                Treat several areas at the same settings and Hone records them under
                one settings block. Each area stays findable in its own history, and areas
                treated at different settings get a block of their own.
              </Lede>
            </div>
            <TreatmentMemoryPanel />
          </Container>
        </Section>

        <Section tone="warm">
          <Container>
            <Title className="max-w-[16ch]">Each detail in its own field</Title>
            <div className="mt-[clamp(1.75rem,3vw,3rem)] grid gap-[clamp(2rem,4vw,4rem)] lg:grid-cols-[0.9fr_1.1fr] lg:items-start">
              <div>
                <p className="text-[0.9375rem] font-medium text-muted">A free-text note</p>
                <p className="mt-3 border-l border-[color:var(--color-hairline-strong)] pl-5 text-[clamp(1.375rem,1.1rem+1vw,1.75rem)] leading-[1.35] text-muted">
                  &ldquo;Upper lip treated, tolerated well.&rdquo;
                </p>
                <Lede className="mt-6 max-w-[42ch]">
                  Hone records the areas treated, the machine settings, probe and lot, how
                  each area was tolerated and the note for next time, each in its own field.
                  That keeps every area findable on its own, and lets Hone tell you when
                  something is missing.
                </Lede>
                <Link
                  href="/features/charting-records"
                  data-event={ANALYTICS_EVENTS.featureCtaClick}
                  className="mt-3 inline-flex min-h-11 items-center text-[0.9375rem] font-medium text-mineral underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]"
                >
                  See every field Hone records
                </Link>
              </div>
              <SessionRecordPreview />
            </div>
          </Container>
        </Section>

        <Section tone="paper" id="how-hone-works">
          <Container>
            <Title className="max-w-[24ch] lg:max-w-none">{POSITIONING.differentiationLine}</Title>
            <div className="mt-[clamp(1.75rem,3vw,3rem)] grid items-start gap-[clamp(2rem,4vw,4rem)] lg:grid-cols-[minmax(18rem,0.75fr)_minmax(0,1.6fr)]">
              <div className="hidden lg:block">
                <CalendarPreview />
              </div>
              <WorkflowGrid steps={WORKFLOW_STEPS} />
            </div>
          </Container>
        </Section>

        <Section tone="band">
          <Container>
            <div className="grid gap-[clamp(1.5rem,3vw,3.5rem)] lg:grid-cols-[0.8fr_1.2fr] lg:items-start">
              <Title className="max-w-[14ch] text-paper">Know what was used, and when</Title>
              <ul className="border-t border-white/15">
                {RECORD_LINES.map((line) => (
                  <li
                    key={line}
                    className="border-b border-white/15 py-4 text-[clamp(1.0625rem,1rem+0.4vw,1.25rem)] leading-[1.45] text-paper"
                  >
                    {line}
                  </li>
                ))}
              </ul>
            </div>
            <Link
              href="/features/charting-records"
              data-event={ANALYTICS_EVENTS.featureCtaClick}
              className="mt-5 inline-flex min-h-11 items-center text-[0.9375rem] font-medium text-[color:var(--color-wash)] underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-paper)]"
            >
              More on records and logs
            </Link>
          </Container>
        </Section>

        <Section tone="paper">
          <Container>
            <Title className="max-w-[18ch]">{POSITIONING.recordsHeading}</Title>
            <FeatureMatrix
              items={OWNERSHIP.map((o) => ({ title: o.title, body: o.body }))}
            />
            <p className="mt-6 text-[0.9375rem] text-muted">
              Read the{" "}
              <Link href="/privacy" className="font-medium text-mineral underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]">
                privacy policy
              </Link>{" "}
              for the full detail.
            </p>
          </Container>
        </Section>

        <Section tone="warm" id="pricing">
          <Container>
            <Title className="max-w-[20ch]">{POSITIONING.pricingHeading}</Title>
            <Lede className="mt-5 max-w-[48ch]">{POSITIONING.noCapsLine}</Lede>
            <p className="mt-3 max-w-[52ch] text-[0.9375rem] leading-[1.6] text-muted">
              {POSITIONING.everyPlanIncludes} {PAYMENT_QUALIFIER}
            </p>

            <div className="mt-[clamp(1.75rem,3vw,3rem)] grid grid-cols-1 border-t border-[color:var(--color-hairline-strong)] sm:grid-cols-3">
              {PRICING_PLANS.map((plan) => (
                <div
                  key={plan.id}
                  className="flex flex-col border-b border-[color:var(--color-hairline)] py-6 sm:px-7 sm:[&:first-child]:pl-0 sm:[&:last-child]:pr-0 sm:[&:not(:first-child)]:border-l sm:[&:not(:first-child)]:border-[color:var(--color-hairline)]"
                >
                  <Subtitle as="h3">{plan.name}</Subtitle>
                  <p className="mt-3">
                    <span className="text-[1.75rem] font-semibold text-ink">
                      {plan.priceLabel ?? "Contact us"}
                    </span>
                    {plan.cadence ? (
                      <span className="text-[0.9375rem] text-muted">{plan.cadence}</span>
                    ) : null}
                  </p>
                  {plan.priceLabel ? <p className="mt-1 text-[0.875rem] text-muted">{PLUS_TAX}</p> : null}
                  {plan.seats ? (
                    <p className="mt-1 text-[0.875rem] text-muted">For {plan.seats}</p>
                  ) : null}
                  <p className="mt-3 text-[0.9375rem] leading-[1.55] text-muted">
                    {plan.bestFor}
                  </p>
                </div>
              ))}
            </div>

            <p className="mt-5 max-w-[60ch] text-[0.9375rem] text-muted">{selfServe ? POSITIONING.selfServeAssuranceLine : POSITIONING.assuranceLine}</p>
            <div className="mt-6">
              <CTAButton
                href="/pricing"
                variant="outline"
                event={ANALYTICS_EVENTS.pricingPlanViewed}
                className="max-sm:w-full"
              >
                See pricing details
              </CTAButton>
            </div>
          </Container>
        </Section>

        <Section tone="band">
          <Container className="text-center">
            <Title className="mx-auto max-w-[18ch] text-paper">
              {POSITIONING.walkthroughHeading}
            </Title>
            <Lede onBand className="mx-auto mt-5 max-w-[52ch]">
              In a walkthrough, we open a returning client and you watch Before Today assemble
              from their history. If Hone fits, we set up your studio and bring your existing
              clients across.
            </Lede>
            <div className="mt-8 flex justify-center">
              <CTAButton
                href={WALKTHROUGH.href}
                onBand
                event={ANALYTICS_EVENTS.primaryCtaClick}
                className="max-sm:w-full"
              >
                {WALKTHROUGH.primaryLabel}
              </CTAButton>
            </div>
          </Container>
        </Section>
      </main>
      <SiteFooter />
      <SafeAnalytics />
      <JsonLd data={organizationLd()} />
      <JsonLd data={webSiteLd()} />
      <JsonLd data={softwareApplicationLd()} />
    </MarketingSurface>
  );
}
