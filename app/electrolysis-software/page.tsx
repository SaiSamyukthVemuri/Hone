import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import posterFrame from "@/app/_media/treatment-memory-setup-frame.png";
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
  Lede,
  CTAButton,
} from "../_components/marketing/primitives";
import { Breadcrumbs } from "../_components/marketing/JsonLd";
import { TreatmentMemoryPanel } from "../_components/marketing/visuals/TreatmentMemoryPanel";
import {
  WalkthroughCTA,
  RelatedLinks,
  FeatureMatrix,
  SpecRows,
  SpecRow,
  SpecRowHead,
  SpecRowBody,
} from "../_components/marketing/sections";
import { WALKTHROUGH, ANALYTICS_EVENTS, POSITIONING } from "@/lib/marketing/content";
import { marketingMetadata } from "@/lib/marketing/metadata";

export const metadata: Metadata = marketingMetadata("/electrolysis-software");

const MANAGES: { title: string; body: string; href?: string; link?: string }[] = [
  {
    title: "Booking and schedule",
    body: "A public booking page that shows real open times and prevents double-booking, and a calendar with day, week and month views.",
    href: "/features/booking-calendar",
    link: "Booking and calendar",
  },
  {
    title: "Client preparation",
    body: "A secure health intake and your own consent forms, completed by the client before the visit.",
  },
  {
    title: "Treatment charting",
    body: "Chart electrolysis and laser sessions at the point of care: mode, energy, machine frequency, probe and lot, minutes and observations.",
    href: "/features/charting-records",
    link: "Charting and records",
  },
  {
    title: "Treatment memory",
    body: "Before a returning client sits down, Hone shows their last settings, probe lot, how they responded and the plan you left.",
    href: "/features/treatment-memory",
    link: "Treatment memory",
  },
  {
    title: "Photos and records",
    body: "Private treatment photos and per-client procedure records, with print-friendly views for inspections.",
  },
  {
    title: "Practice operations",
    body: "Client tags, pinned notes, postcare emails from your own saved text, and a CSV data export you can download any time.",
  },
];

export default function ElectrolysisSoftwarePage() {
  return (
    <MarketingSurface>
      <SkipLink />
      <SiteHeader />
      <Breadcrumbs
        items={[
          { name: "Home", path: "/" },
          { name: "Electrolysis software", path: "/electrolysis-software" },
        ]}
      />
      <main id="main-content" className="scroll-mt-16">
        <Container className="grid items-center gap-x-[clamp(2.5rem,5vw,5rem)] gap-y-10 pb-[var(--mk-section-pad)] pt-[clamp(1rem,0.5rem+1.25vw,1.75rem)] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
          <div>
            <Display className="max-w-[18ch]">
              Electrolysis software built around the treatment record
            </Display>
            <Lede className="mt-5 max-w-[38rem]">
              Hone is practice software for electrologists. It keeps a separate history for
              every treated area and brings last time&rsquo;s settings forward before the next
              appointment.
            </Lede>
            <div className="mt-7 flex flex-wrap items-center gap-x-6 gap-y-3">
              <CTAButton
                href={WALKTHROUGH.href}
                event={ANALYTICS_EVENTS.primaryCtaClick}
                className="max-sm:w-full"
              >
                {WALKTHROUGH.primaryLabel}
              </CTAButton>
              <CTAButton
                href={WALKTHROUGH.secondaryHref}
                variant="secondary"
                event={ANALYTICS_EVENTS.secondaryCtaClick}
              >
                {WALKTHROUGH.secondaryLabel}
              </CTAButton>
            </div>
          </div>

          <figure className="m-0 overflow-hidden rounded-[var(--mk-radius-frame)] border border-[color:var(--color-hairline)] bg-warm">
            <Image
              src={posterFrame}
              alt="Hone&rsquo;s treatment-memory panel, headed &ldquo;The exact setup you used&rdquo;, listing what was recorded for two treated areas (midline upper lip and bilateral chin), each with machine frequency, probe and lot number, mode, energy, timing and minutes."
              priority
              sizes="(min-width: 1640px) 680px, (min-width: 1024px) 43vw, 92vw"
              className="block aspect-video w-full object-cover"
            />
          </figure>
        </Container>

        <Section tone="warm">
          <Container>
            <Title className="max-w-2xl">How Hone works</Title>
            <SpecRows>
              <SpecRow>
                <SpecRowHead>Who it&rsquo;s for</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Solo electrologists and small studios of up to three practitioners. Plans are
                    in US dollars (USD).
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Before the client sits down</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Open a returning client and the briefing is there, built from their previous
                    treatments: areas, settings, probe and lot, skin response and what you flagged
                    for next time.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Every area keeps its own history</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Treat four areas at the same settings and Hone records those settings once,
                    for all four. Each area carries the treatment into its own history and can be
                    searched by name.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Recorded as fields</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Area and side, mode and modality, energy, frequency and pulse count, probe
                    type and lot, tolerance, skin response and the note for next time are each
                    recorded as a field. That is how Hone keeps each area separate, brings the
                    right one forward and flags what is missing.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Know what was used, and when</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Probe lots are linked to your inventory. Sterile-item and disinfectant expiry
                    dates go into an append-only log. The record has a print-friendly view, and
                    Hone flags gaps: a missing lot, aftercare not marked or a completed
                    appointment not yet charted.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Plans</SpecRowHead>
                <SpecRowBody>
                  <p>{POSITIONING.noCapsLine}</p>
                  <p>
                    <Link
                      href="/pricing"
                      className="inline-flex min-h-11 items-center font-medium text-mineral underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-mineral)]"
                    >
                      See pricing
                    </Link>
                  </p>
                </SpecRowBody>
              </SpecRow>
            </SpecRows>
          </Container>
        </Section>

        <Section tone="paper">
          <Container>
            <Title className="max-w-2xl">
              Booking, intake, consent, treatment, follow-up and the client portal share one
              record
            </Title>
            <FeatureMatrix
              items={MANAGES.map((m) => ({
                title: m.title,
                body: m.body,
                link: m.href && m.link ? { href: m.href, label: m.link } : undefined,
              }))}
            />
          </Container>
        </Section>

        <Section tone="warm">
          <Container className="grid items-center gap-x-[clamp(2.5rem,5vw,5rem)] gap-y-10 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
            <div>
              <Title>Electrolysis is a course of treatment</Title>
              <Lede className="mt-4">
                What matters at the next appointment is what was done to each area and how it
                responded. Hone keeps that for each area and brings it forward before the client
                sits down.
              </Lede>
            </div>
            <TreatmentMemoryPanel />
          </Container>
        </Section>

        <RelatedLinks
          title="Each part in detail"
          links={[
            {
              href: "/features/treatment-memory",
              label: "Treatment memory",
              blurb: "How last time's settings reach the next appointment.",
            },
            {
              href: "/features/charting-records",
              label: "Charting and records",
              blurb: "The fields an electrolysis record is made of.",
            },
            {
              href: "/features/booking-calendar",
              label: "Booking and calendar",
              blurb: "Booking connected to the treatment record.",
            },
          ]}
        />

        <WalkthroughCTA
          title={POSITIONING.walkthroughHeading}
          body="A founder-led walkthrough of the real app. We reply within one business day to set a time."
        />
      </main>
      <SiteFooter />
      <SafeAnalytics />
    </MarketingSurface>
  );
}
