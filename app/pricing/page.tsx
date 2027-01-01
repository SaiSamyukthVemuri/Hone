import type { Metadata } from "next";
import { PageRevision } from "@/app/_components/marketing/PageRevision";
import Link from "next/link";
import { SafeAnalytics } from "../_components/SafeAnalytics";
import { SiteHeader } from "../_components/marketing/SiteHeader";
import { SkipLink } from "@/app/_components/marketing/SkipLink";
import { SiteFooter } from "../_components/marketing/SiteFooter";
import {
  MarketingSurface,
  Container,
  Section,
  Display,
  Title,
  Subtitle,
  Lede,
  CTAButton,
} from "../_components/marketing/primitives";
import { JsonLd, Breadcrumbs } from "../_components/marketing/JsonLd";
import { faqPageLd } from "@/lib/marketing/jsonld";
import {
  POSITIONING,
  PRICING_PLANS,
  PRICING_ASSURANCES,
  SELF_SERVE_ASSURANCES,
  PLUS_TAX,
  PAYMENT_QUALIFIER,
  CARD_FEE_LINE,
  REPLACES_STATEMENT,
  WALKTHROUGH,
  CONTACT_EMAIL,
  ANALYTICS_EVENTS,
} from "@/lib/marketing/content";
import { teamAllowance } from "@/lib/subscriptions/plans";
import { marketingMetadata } from "@/lib/marketing/metadata";
import {
  SELF_SERVE_PRICING_FOOTNOTE,
  getPlanChoices,
  type PlanChoice,
} from "@/lib/subscriptions/plan-selection";

export const metadata: Metadata = marketingMetadata("/pricing");

const INCLUDED: string[] = [
  "Treatment memory: the Before Today briefing for every returning client",
  "Treatment charting for electrolysis and laser",
  "Client health intake",
  "Your own consent forms",
  "Private treatment photos and procedure records",
  "Client follow-up and postcare",
  `Owner-run card payments. ${PAYMENT_QUALIFIER}`,
  "The client portal",
  "CSV data export at any time, with a list of what it includes",
];

function pricingFaq(selfServe: boolean) {
  return [
    {
      q: "How much does Hone cost?",
      a: `Solo is US$49/month for one practitioner. Studio is US$99/month for up to three practitioners. If your studio has more than three practitioners, contact us. All prices are in US dollars (USD), ${PLUS_TAX}.`,
    },
    {
      q: "Is there a setup fee?",
      a: selfServe ? "There is no setup fee. Choose Solo or Studio to get started." : "No. Setup is founder-led during onboarding, and you can cancel anytime.",
    },
    {
      q: "What's included on each plan?",
      a: "Every plan includes the full Hone workflow: booking, intake and consent, charting, treatment memory, photos and records, and client follow-up. Plans differ only by who they are for and how many practitioners they cover.",
    },
    {
      q: "Can I bring my existing client history into Hone?",
      a: `Yes. Standard client import is free${selfServe ? `. Write to ${CONTACT_EMAIL} and we` : " and part of guided onboarding. We"} help bring history over from paper cards, spreadsheets or another tool.`,
    },
    {
      q: "How do payments work?",
      a: `Hone connects to your own Stripe account, so payments and payouts go directly to you and card details never touch Hone's servers. ${PAYMENT_QUALIFIER}`,
    },
    {
      q: "Can my clients book online?",
      a: "Yes. Each studio has its own public booking link on hone.care. A client chooses from the services and times the studio has published, and the studio's own availability and rules decide what is offered.",
    },
    {
      q: "Can clients change or cancel their own appointment?",
      a: "Where the studio's policy allows it, yes. A client's appointment emails carry private links to reschedule or cancel it.",
    },
    {
      q: "How does the Studio plan work?",
      a: selfServe ? "Studio is US$99 per month for up to three practitioners, including the owner, plus one receptionist. Choose Studio to sign up. Contact us for a larger team." : "Studio covers up to three practitioners at US$99/month, and Studio setup is completed through guided onboarding. If your studio has more than three practitioners, get in touch and we'll set up a plan that fits.",
    },
    {
      q: "Does Hone replace my other tools?",
      a: REPLACES_STATEMENT,
    },
  ];
}

function PlanColumn({ plan, choice }: { plan: (typeof PRICING_PLANS)[number]; choice?: PlanChoice }) {
  return (
    <div className="flex flex-col border-b border-[color:var(--color-hairline)] py-6 sm:px-7 sm:[&:first-child]:pl-0 sm:[&:last-child]:pr-0 sm:[&:not(:first-child)]:border-l sm:[&:not(:first-child)]:border-[color:var(--color-hairline)]">
      <Subtitle as="h2">{plan.name}</Subtitle>

      <p className="mt-3">
        <span className="text-[2rem] font-semibold leading-[1.15] text-ink">
          {plan.priceLabel ?? "Contact us"}
        </span>
        {plan.cadence ? (
          <span className="text-[0.9375rem] text-muted"> {plan.cadence}</span>
        ) : null}
      </p>
      {plan.priceLabel ? <p className="mt-1 text-[0.875rem] text-muted">{PLUS_TAX}</p> : null}
      {plan.seats && !choice ? (
        <p className="mt-1 text-[0.9375rem] text-muted">For {plan.seats}</p>
      ) : null}

      <p className="mt-4 text-[1rem] leading-[1.55] text-ink">{plan.bestFor}</p>

      {plan.transition ? (
        <p className="mt-3 text-[0.9375rem] leading-[1.55] text-[color:var(--color-mineral-deep)]">
          {plan.transition}
        </p>
      ) : null}
      {choice ? (
        <div className="mt-4">
          <p className="mb-3 text-sm text-muted">{teamAllowance(choice.plan)}</p>
          <CTAButton href={choice.href} event={ANALYTICS_EVENTS.pricingPlanViewed}>
            {choice.label}
          </CTAButton>
        </div>
      ) : plan.id === "studio" ? (
        <p className="mt-3 text-[0.9375rem] leading-[1.55] text-muted">
          Studio setup is completed through guided onboarding.
        </p>
      ) : null}
    </div>
  );
}

export default function PricingPage() {
  const planChoices = getPlanChoices(process.env);
  const FAQ = pricingFaq(planChoices.length > 0);
  return (
    <MarketingSurface>
      <SkipLink />
      <SiteHeader />
      <Breadcrumbs
        items={[
          { name: "Home", path: "/" },
          { name: "Pricing", path: "/pricing" },
        ]}
      />
      <main id="main-content" className="scroll-mt-16">
        <Container className="pt-[clamp(1rem,0.5rem+1.25vw,1.75rem)]">
          <div>
            <Display className="max-w-[18ch]">{POSITIONING.pricingHeading}</Display>

            <Lede className="mt-5 max-w-[38rem]">{POSITIONING.noCapsLine}</Lede>
          </div>
        </Container>

        <Container className="pb-[var(--mk-section-pad)] pt-[clamp(1.75rem,1rem+2vw,3rem)]">
          <div className="grid grid-cols-1 border-t border-[color:var(--color-hairline-strong)] sm:grid-cols-3">
            {PRICING_PLANS.map((plan) => (
              <PlanColumn key={plan.id} plan={plan} choice={planChoices.find((c) => c.plan === plan.id)} />
            ))}
          </div>
          <ul className="mt-6 grid grid-cols-2 gap-x-6 border-t border-[color:var(--color-hairline)] text-[0.9375rem] text-ink sm:grid-cols-4">
            {(planChoices.length > 0 ? SELF_SERVE_ASSURANCES : PRICING_ASSURANCES).map((a) => (
              <li key={a} className="border-b border-[color:var(--color-hairline)] py-3">
                {a}
              </li>
            ))}
          </ul>
          {planChoices.length === 0 ? (
          <p className="mt-3 text-[0.875rem] text-muted">
            All prices are in US dollars. Any tax that applies is added at checkout. Sign-up is
            by invitation for now, and we set up your studio with you. An invitation does not
            start a paid plan.
          </p>
          ) : (
            <p className="mt-3 text-[0.875rem] text-muted">{SELF_SERVE_PRICING_FOOTNOTE}</p>
          )}
          <p className="mt-2 text-[0.875rem] text-muted">{CARD_FEE_LINE}</p>
          <CTAButton
            href={WALKTHROUGH.href}
            event={ANALYTICS_EVENTS.primaryCtaClick}
            className="mt-7 max-sm:w-full"
          >
            {WALKTHROUGH.primaryLabel}
          </CTAButton>
        </Container>

        <Section tone="warm">
          <Container className="grid gap-x-[clamp(2.5rem,5vw,5rem)] gap-y-8 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
            <div>
              <Title>What every plan includes</Title>
              <Lede className="mt-4">No part of the workflow is held back for a higher plan.</Lede>
            </div>
            <div>
              <ul className="grid gap-x-8 border-t border-[color:var(--color-hairline-strong)] sm:grid-cols-2">
                {INCLUDED.map((item) => (
                  <li
                    key={item}
                    className="border-b border-[color:var(--color-hairline)] py-3 text-[1rem] leading-[1.5] text-ink"
                  >
                    {item}
                  </li>
                ))}
              </ul>
              <p className="mt-5 text-[0.9375rem] leading-[1.6] text-muted">
                {PAYMENT_QUALIFIER} {REPLACES_STATEMENT}
              </p>
            </div>
          </Container>
        </Section>

        <Section tone="paper">
          <Container className="grid gap-x-[clamp(2.5rem,5vw,5rem)] gap-y-6 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.7fr)]">
            <Title className="max-w-[14ch]">Pricing questions</Title>
            <div className="max-w-[64ch]">
              <dl className="border-t border-[color:var(--color-hairline-strong)]">
                {FAQ.map((item) => (
                  <div key={item.q} className="border-b border-[color:var(--color-hairline)] py-5">
                    <dt>
                      <Subtitle as="h3">{item.q}</Subtitle>
                    </dt>
                    <dd className="mt-2 text-[1rem] leading-[1.6] text-muted">{item.a}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-6 text-[0.9375rem] text-muted">
                To ask something first,{" "}
                <Link
                  href={`mailto:${CONTACT_EMAIL}`}
                  className="font-medium text-mineral underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]"
                >
                  email us
                </Link>{" "}
                or{" "}
                <Link
                  href={WALKTHROUGH.href}
                  data-event={ANALYTICS_EVENTS.primaryCtaClick}
                  className="font-medium text-mineral underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]"
                >
                  request a walkthrough
                </Link>
                .
              </p>
            </div>
          </Container>
        </Section>

        <Section tone="band">
          <Container className="text-center">
            <Title className="mx-auto max-w-2xl text-paper">See Hone before you decide</Title>
            <Lede onBand className="mx-auto mt-4 max-w-xl">
              We reply within one business day to set a time, then walk through your workflow in
              the real app.
            </Lede>
            <div className="mt-7 flex justify-center">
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
        <PageRevision path="/pricing" />
      </main>
      <SiteFooter />
      <SafeAnalytics />
      <JsonLd data={faqPageLd(FAQ)} />
    </MarketingSurface>
  );
}
