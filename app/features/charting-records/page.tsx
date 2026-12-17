import type { Metadata } from "next";
import { PageRevision } from "@/app/_components/marketing/PageRevision";
import { SafeAnalytics } from "../../_components/SafeAnalytics";
import { SiteHeader } from "../../_components/marketing/SiteHeader";
import { SkipLink } from "@/app/_components/marketing/SkipLink";
import { SiteFooter } from "../../_components/marketing/SiteFooter";
import {
  MarketingSurface,
  Container,
  Section,
  Display,
  Title,
  Lede,
  CTAButton,
} from "../../_components/marketing/primitives";
import { Breadcrumbs } from "../../_components/marketing/JsonLd";
import { SessionRecordPreview } from "../../_components/marketing/visuals/SessionRecordPreview";
import {
  WalkthroughCTA,
  RelatedLinks,
  FeatureMatrix,
  SpecRows,
  SpecRow,
  SpecRowHead,
  SpecRowBody,
} from "../../_components/marketing/sections";
import { WALKTHROUGH, ANALYTICS_EVENTS } from "@/lib/marketing/content";
import { marketingMetadata } from "@/lib/marketing/metadata";

export const metadata: Metadata = marketingMetadata("/features/charting-records");

const FIELDS: readonly string[] = [
  "Area and side",
  "Mode and modality",
  "Energy",
  "Frequency",
  "Pulse count",
  "Split readings",
  "Probe type",
  "Probe lot",
  "Tolerance",
  "Skin response",
  "Aftercare",
  "Next-treatment note",
];

const CAPABILITIES: { title: string; body: string }[] = [
  {
    title: "Point-of-care charting",
    body: "Chart electrolysis and laser sessions on one page: mode (thermolysis, blend or galvanic), Apilus modality, energy, machine frequency and per-pass readings.",
  },
  {
    title: "Structured probe and lot",
    body: "Select a validated probe by brand, material, and size, and record the probe lot number from a searchable active-lot picker drawn from your sterile-item records. Manual entry is always available.",
  },
  {
    title: "Areas, laterality, and minutes",
    body: "Record several treatment areas under one machine-settings block, each with its own laterality, plus the minutes performed for that block for treatment-time tracking.",
  },
  {
    title: "Observations and response",
    body: "Tag what you saw with quick observation chips, and record how each area was tolerated and any reaction, alongside free-text notes.",
  },
  {
    title: "Procedure records and print views",
    body: "Generate per-client procedure records from charted sessions, filterable by client and date, and open clean, print-friendly views for inspections.",
  },
  {
    title: "Traceability and logs",
    body: "Trace a probe lot to the areas that recorded it, and keep sterile-item and disinfectant logs with lot numbers, expiry, and replace-by dates, with an append-only edit history.",
  },
];

export default function ChartingRecordsPage() {
  return (
    <MarketingSurface>
      <SkipLink />
      <SiteHeader />
      <Breadcrumbs
        items={[
          { name: "Home", path: "/" },
          { name: "Electrolysis software", path: "/electrolysis-software" },
          { name: "Charting and records", path: "/features/charting-records" },
        ]}
      />
      <main id="main-content" className="scroll-mt-16">
        <Container className="grid items-start gap-x-[clamp(2.5rem,5vw,5rem)] gap-y-10 pb-[var(--mk-section-pad)] pt-[clamp(1rem,0.5rem+1.25vw,1.75rem)] lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
          <div>
            <Display className="max-w-[18ch]">Electrolysis charting for each treated area</Display>
            <Lede className="mt-5 max-w-[38rem]">
              Each treated area is charted with its side, the settings used, probe and lot,
              tolerance and skin response.
            </Lede>
            <CTAButton
              href={WALKTHROUGH.href}
              event={ANALYTICS_EVENTS.primaryCtaClick}
              className="mt-7 max-sm:w-full"
            >
              {WALKTHROUGH.primaryLabel}
            </CTAButton>
          </div>
          <SessionRecordPreview />
        </Container>

        <Section tone="warm">
          <Container>
            <Title className="max-w-2xl">What one treatment record holds</Title>
            <ul className="mt-6 grid grid-cols-2 gap-x-8 border-t border-[color:var(--color-hairline-strong)] sm:grid-cols-3 lg:grid-cols-4">
              {FIELDS.map((field) => (
                <li
                  key={field}
                  className="border-b border-[color:var(--color-hairline)] py-2.5 text-[1rem] text-ink"
                >
                  {field}
                </li>
              ))}
            </ul>
            <FeatureMatrix items={CAPABILITIES} />
          </Container>
        </Section>

        <Section tone="paper">
          <Container>
            <Title className="max-w-2xl">How the record is kept</Title>
            <SpecRows>
              <SpecRow>
                <SpecRowHead>Recorded by area</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Each treated area is recorded as an area, with its own side. Treat several
                    areas at the same settings and those settings are recorded once, for that
                    group, and every area in it carries the treatment into its own history.
                    Months later, the chin&rsquo;s history lists every treatment that included the
                    chin.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Clinical notes are append-only</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Correcting a clinical note records a new revision that supersedes the old
                    one, so the original stays readable. Sterile-item and disinfectant records
                    keep an append-only log of their own.
                  </p>
                  <p>
                    Treatment records themselves stay editable, so a value you change is the
                    value the record shows, and the same is true of the next-treatment note. Only
                    clinical notes are append-only.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Lots, sterile items and expiry</SpecRowHead>
                <SpecRowBody>
                  <p>
                    The probe lot is part of the treatment record and linked to your inventory.
                    Sterile items and disinfectant carry expiry dates in a log. When you need to
                    show what was used on a given day, there&rsquo;s a print-friendly view.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Photos</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Treatment photos attach to the record. They are stored privately, with
                    location and camera data removed, and open only through links that expire
                    within a minute.
                  </p>
                </SpecRowBody>
              </SpecRow>
              <SpecRow>
                <SpecRowHead>Gaps are flagged</SpecRowHead>
                <SpecRowBody>
                  <p>
                    Hone flags a missing probe lot, aftercare not marked and a completed
                    appointment not yet charted.
                  </p>
                  <p>
                    Hone supports record-keeping workflows; studios remain responsible for
                    meeting their local public-health requirements.
                  </p>
                </SpecRowBody>
              </SpecRow>
            </SpecRows>
          </Container>
        </Section>

        <RelatedLinks
          title="Related pages"
          links={[
            {
              href: "/features/treatment-memory",
              label: "Treatment memory",
              blurb: "The Before Today briefing is built from this charting.",
            },
            {
              href: "/features/booking-calendar",
              label: "Booking and calendar",
              blurb: "Each appointment links to the session you chart for it.",
            },
            {
              href: "/electrolysis-software",
              label: "Electrolysis practice software",
              blurb: "See how charting and records fit the rest of the practice.",
            },
          ]}
        />

        <WalkthroughCTA
          title="See a session charted"
          body="We reply within one business day to set a time, then chart a session with you and pull a procedure record."
        />
        <PageRevision path="/features/charting-records" />
      </main>
      <SiteFooter />
      <SafeAnalytics />
    </MarketingSurface>
  );
}
