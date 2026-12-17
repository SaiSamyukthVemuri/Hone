import type { Metadata } from "next";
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
import { Breadcrumbs } from "../_components/marketing/JsonLd";
import { ProductFilm } from "../_components/marketing/ProductFilm";
import { DemoForm } from "../_components/DemoForm";
import { ANALYTICS_EVENTS, FILM, WALKTHROUGH } from "@/lib/marketing/content";
import { marketingMetadata } from "@/lib/marketing/metadata";

export const metadata: Metadata = marketingMetadata("/demo");

const WHAT_YOU_WILL_SEE: readonly string[] = [
  "The Before Today briefing for a returning client",
  "One client, several areas, each with its own history",
  "The treatment form, field by field",
  "Probe lot, sterile-item and expiry logging",
  "The booking page and the studio calendar",
  "Where your records live and how you export them",
];

const WHAT_HAPPENS: { step: string; body: string }[] = [
  { step: "1", body: "Tell us a little about your practice using the form." },
  { step: "2", body: "We reply by email within one business day to set up a time. Nothing is booked automatically." },
  { step: "3", body: "On a call, we walk through your workflow in the real app: booking, charting, treatment memory and records." },
  { step: "4", body: "We decide together whether Hone fits your practice. If it doesn't, we'll say so." },
];

export default function DemoPage() {
  return (
    <MarketingSurface>
      <SkipLink />
      <SiteHeader />
      <Breadcrumbs
        items={[
          { name: "Home", path: "/" },
          { name: "Walkthrough", path: "/demo" },
        ]}
      />
      <main id="main-content" className="scroll-mt-16">
        <Container className="grid gap-x-[clamp(2.5rem,5vw,5rem)] gap-y-8 pb-[var(--mk-section-pad)] pt-[clamp(1rem,0.5rem+1.25vw,1.75rem)] lg:grid-cols-[minmax(0,1fr)_minmax(26rem,34rem)] lg:grid-rows-[auto_1fr] lg:items-start">
          <div className="lg:col-start-1 lg:row-start-1">
            <Display className="max-w-[16ch]">{WALKTHROUGH.demoHeading}</Display>
            <Lede className="mt-5 max-w-[38rem]">
              A walkthrough is a live screen share. We open a returning client and you watch
              Before Today assemble from their history, then chart a treatment together so you
              can see where the fields go.
            </Lede>
          </div>

          <section
            id="request"
            aria-labelledby="request-title"
            className="rounded-[12px] border border-[color:var(--color-hairline)] bg-white p-5 sm:p-8 lg:col-start-2 lg:row-span-2 lg:row-start-1"
          >
            <Subtitle as="h2" className="text-ink">
              <span id="request-title">Tell us about your practice</span>
            </Subtitle>
            <p className="mt-2 text-[0.9375rem] leading-[1.55] text-muted">
              We use this to tailor the walkthrough. We reply within one business day to set
              up a time.
            </p>
            <div className="mt-6">
              <DemoForm />
            </div>
          </section>

          <div className="lg:col-start-1 lg:row-start-2">
            <Subtitle as="h2">What happens next</Subtitle>
            <ol className="mt-4 space-y-3.5">
              {WHAT_HAPPENS.map((s) => (
                <li
                  key={s.step}
                  className="grid grid-cols-[1.5rem_minmax(0,1fr)] text-[1rem] leading-[1.55] text-ink"
                >
                  <span aria-hidden="true" className="font-semibold tabular-nums text-mineral">
                    {s.step}
                  </span>
                  <span>{s.body}</span>
                </li>
              ))}
            </ol>
          </div>
        </Container>

        <Section tone="band">
          <Container>
            <Lede onBand className="mb-6 max-w-[50ch]">
              {`The same app in a ${FILM.durationSeconds}-second film, without sound.`}
            </Lede>
            <ProductFilm />
          </Container>
        </Section>

        <Section tone="paper">
          <Container className="grid gap-x-[clamp(2.5rem,5vw,5rem)] gap-y-10 lg:grid-cols-2">
            <div>
              <Title className="max-w-[22ch]">What the walkthrough covers</Title>
              <ul className="mt-6 border-t border-[color:var(--color-hairline)]">
                {WHAT_YOU_WILL_SEE.map((item) => (
                  <li
                    key={item}
                    className="border-b border-[color:var(--color-hairline)] py-3 text-[1rem] leading-[1.5] text-ink"
                  >
                    {item}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <Title className="max-w-[22ch]">If Hone fits, we set your studio up</Title>
              <Lede className="mt-4">
                We bring your existing clients across as part of setup. Standard import is
                included, and there is no setup fee.
              </Lede>
              <CTAButton
                href="#request"
                event={ANALYTICS_EVENTS.primaryCtaClick}
                className="mt-7 max-sm:w-full"
              >
                {WALKTHROUGH.primaryLabel}
              </CTAButton>
            </div>
          </Container>
        </Section>
      </main>
      <SiteFooter />
      <SafeAnalytics />
    </MarketingSurface>
  );
}
