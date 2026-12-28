export const CANONICAL_HOST = "https://hone.care" as const;
export const CONTACT_EMAIL = "hello@hone.care" as const;

export const POSITIONING = {
  category: "Electrolysis practice software",
  differentiator: "Treatment memory",
  corePromise: "Hone carries the important details from one appointment into the next.",
  heroEyebrow: "Electrolysis practice software",
  heroH1: "Start the next treatment where the last one ended",
  heroSub:
    "Each treated area keeps its own history. Before a returning client sits down, Hone brings forward last time's settings, response and notes.",
  differentiationLine: "One record, from booking to payment",
  keepPhrase: "Treatment memory for electrologists",
  assuranceLine:
    "Setup is founder-led, standard client import is free, there is no setup fee and you can cancel anytime.",
  selfServeAssuranceLine:
    "Your studio opens when you pay, standard client import is free, there is no setup fee and you can cancel anytime.",
  noCapsLine:
    "Every plan includes the full treatment workflow, with no cap on clients or appointments.",
  everyPlanIncludes:
    "Included on every plan: treatment memory, charting, intake, consent, photos, follow-up, payments, a client portal and CSV export.",
  pricingHeading: "Plans in US dollars (USD)",
  recordsHeading: "How your records are kept",
  walkthroughHeading: "See it with a returning client",
  demoDataLabel: "Demo data. Actual Hone application.",
} as const;

export const FILM = {
  src: "/film/hone-treatment-memory-v3-1.mp4",
  type: "video/mp4",
  durationSeconds: 25,
  width: 1920,
  height: 1080,
  hasAudioTrack: false,
  accessibleName: "Hone treatment-memory product film, 25 seconds, silent",
  transcript: [
    "“Monday, Sep 14. Your next client has a history.” Shown over the studio calendar in week view.",
    "“Hone. Treatment memory for electrologists.” The title card.",
    "“Treatment memory: see what happened last time. Areas treated, how she responded, and the note left for this visit.” Shown over the Last Treatment card: areas treated, response and tolerance per area, a Watch Today caution, setup used per area, consultation and skin/hair.",
    "“Treatment memory: the exact setup you used.” Shown over the Setup Used card: two areas, each with frequency, probe and lot, modality, level, timing, percentage, pulses, duration and a numbing note.",
    "“Charting: record today's treatment.” Shown over the appointment page: confirmed session, pinned notes, allergies and client summary.",
    "“One client record: appointments, records, and treatment history together.” Shown over the client profile, with its tabs and pinned notes marked visible on every appointment.",
    "“Hone. Pick up where you left off. hone.care” The end card.",
  ],
} as const;

export const DEMO_FLOW = "lead_capture" as const;

export const WALKTHROUGH = {
  href: "/demo",
  primaryLabelShort: "Request a walkthrough",
  primaryLabel: "Request a walkthrough",
  secondaryLabel: "See how treatment memory works",
  secondaryHref: "/features/treatment-memory",
  demoHeading: "See it with a returning client",
  submitLabel: "Request my walkthrough",
  submitPendingLabel: "Sending…",
  successMessage:
    "Thanks, we'll be in touch within one business day to set up your walkthrough.",
} as const;

export const CURRENCY = "USD" as const;
export const STUDIO_PRICE_PUBLISHED = true as const;

export type PricingPlan = {
  id: "solo" | "studio" | "larger";
  name: string;
  priceLabel: string | null;
  cadence: string | null;
  bestFor: string;
  transition?: string;
  seats?: string;
};

export const PRICING_PLANS: ReadonlyArray<PricingPlan> = [
  {
    id: "solo",
    name: "Solo",
    priceLabel: "US$49",
    cadence: "/month",
    bestFor: "Established solo electrologists.",
    seats: "1 practitioner",
  },
  {
    id: "studio",
    name: "Studio",
    priceLabel: STUDIO_PRICE_PUBLISHED ? "US$99" : null,
    cadence: STUDIO_PRICE_PUBLISHED ? "/month" : null,
    bestFor: "Small studios with up to three practitioners.",
    seats: "up to 3 practitioners",
  },
  {
    id: "larger",
    name: "Larger studios",
    priceLabel: null,
    cadence: null,
    bestFor: "Studios with more than three practitioners. Get in touch and we'll set up a plan that fits.",
    seats: "more than 3 practitioners",
  },
] as const;

export const PRICING_ASSURANCES: ReadonlyArray<string> = [
  "Founder-led setup",
  "Free standard client import",
  "No setup fee",
  "Cancel anytime",
] as const;

export const SELF_SERVE_ASSURANCES: ReadonlyArray<string> = ["Your studio opens when you pay", ...PRICING_ASSURANCES.slice(1)];

export const PLUS_TAX = "plus tax where it applies" as const;

export const PAYMENT_QUALIFIER =
  "You connect your own Stripe account in Hone. Hone's 0.5% fee on card payments starts only after you accept it." as const;

export const CARD_FEE_LINE =
  "Card payments: Stripe's fees plus a 0.5% Hone fee on eligible client payments. The Hone fee starts for your studio only after its owner accepts it." as const;

export const REPLACES_STATEMENT =
  "Hone can replace a separate booking calendar, intake tool, treatment-notes system, and client portal for practices that fit Hone's current workflow." as const;

export const CAPABILITY_GROUPS: ReadonlyArray<{ label: string; outcome: string }> = [
  { label: "Booking and schedule", outcome: "Get booked" },
  { label: "Client preparation", outcome: "Prepare for the client" },
  { label: "Treatment charting", outcome: "Record the treatment" },
  { label: "Treatment memory", outcome: "Preserve treatment memory" },
  { label: "Photos and records", outcome: "Follow up professionally" },
  { label: "Practice operations", outcome: "Run the practice" },
] as const;

export type NavLink = { href: string; label: string };

export const PRODUCT_MENU: ReadonlyArray<NavLink> = [
  { href: "/electrolysis-software", label: "Electrolysis software" },
  { href: "/features/treatment-memory", label: "Treatment memory" },
  { href: "/features/booking-calendar", label: "Booking and calendar" },
  { href: "/features/charting-records", label: "Charting and records" },
] as const;

export const PRIMARY_NAV: ReadonlyArray<NavLink> = [
  { href: "/electrolysis-software", label: "Product" },
  { href: "/pricing", label: "Pricing" },
  { href: "/resources", label: "Resources" },
  { href: "/login", label: "Sign in" },
] as const;

export type FooterGroup = { title: string; links: ReadonlyArray<NavLink> };

export const FOOTER_GROUPS: ReadonlyArray<FooterGroup> = [
  {
    title: "Product",
    links: [
      { href: "/electrolysis-software", label: "Electrolysis software" },
      { href: "/features/treatment-memory", label: "Treatment memory" },
      { href: "/features/booking-calendar", label: "Booking and calendar" },
      { href: "/features/charting-records", label: "Charting and records" },
      { href: "/pricing", label: "Pricing" },
    ],
  },
  {
    title: "Guides",
    links: [
      { href: "/resources", label: "All guides" },
      {
        href: "/resources/electrolysis-treatment-record-checklist",
        label: "Treatment record checklist",
      },
      {
        href: "/resources/moving-an-electrolysis-practice-from-paper-records",
        label: "Moving from paper records",
      },
    ],
  },
  {
    title: "Talk to us",
    links: [
      { href: "/demo", label: "Request a walkthrough" },
      { href: `mailto:${CONTACT_EMAIL}`, label: CONTACT_EMAIL },
    ],
  },
] as const;

export const FOOTER_LEGAL: ReadonlyArray<NavLink> = [
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  { href: "/login", label: "Sign in" },
] as const;

export type MarketingPage = {
  path: string;
  title: string | null;
  description: string | null;
  indexable: boolean;
};

export const MARKETING_PAGES: ReadonlyArray<MarketingPage> = [
  {
    path: "/",
    title: "Hone | Electrolysis practice software with treatment memory",
    description:
      "Electrolysis practice software that keeps a separate history for every treated area. Last time's settings, probe lot and response come forward before the next appointment.",
    indexable: true,
  },
  {
    path: "/electrolysis-software",
    title: "Electrolysis software built around the treatment record | Hone",
    description:
      "Practice software for electrologists. Modality, settings, probe and lot recorded per treated area, with booking, intake and consent connected to the same record.",
    indexable: true,
  },
  {
    path: "/pricing",
    title: "Pricing | Hone",
    description:
      "Plans in US dollars (USD). Every plan includes the full treatment workflow, with no cap on clients or appointments and no setup fee.",
    indexable: true,
  },
  {
    path: "/features/treatment-memory",
    title: "Treatment memory for electrologists | Hone",
    description:
      "Every treated area keeps its own history. Before a returning client sits down, Hone assembles last time's settings, probe lot, response and cautions into one view.",
    indexable: true,
  },
  {
    path: "/features/booking-calendar",
    title: "Booking and calendar, connected to the record | Hone",
    description:
      "Give clients an online booking page with real open times and double-booking protection, and see your day, week or month on one calendar.",
    indexable: true,
  },
  {
    path: "/features/charting-records",
    title: "Electrolysis charting and records | Hone",
    description:
      "Electrolysis charting by treated area: mode, modality, energy, frequency, pulses, probe and lot, laterality, tolerance and skin response.",
    indexable: true,
  },
  {
    path: "/demo",
    title: "Request a walkthrough | Hone",
    description:
      "In a founder-led walkthrough, we open a returning client and you watch the Before Today briefing assemble from their history.",
    indexable: true,
  },
  {
    path: "/resources",
    title: "Electrolysis practice resources and record-keeping guides | Hone",
    description:
      "Guides on running an electrolysis practice, keeping treatment records and moving from paper, written by the team building Hone.",
    indexable: true,
  },
  {
    path: "/resources/electrolysis-treatment-record-checklist",
    title: "Electrolysis treatment record checklist | Hone",
    description:
      "A checklist of what to capture in an electrolysis treatment record: client details, consent, machine settings, probe and lot, areas, response and aftercare.",
    indexable: true,
  },
  {
    path: "/resources/moving-an-electrolysis-practice-from-paper-records",
    title: "Moving an electrolysis practice from paper records | Hone",
    description:
      "How to move an electrolysis practice from paper treatment cards to structured digital records without losing client history.",
    indexable: true,
  },
  { path: "/privacy", title: null, description: null, indexable: true },
  { path: "/terms", title: null, description: null, indexable: true },
] as const;

export const SITEMAP_PATHS: ReadonlyArray<string> = MARKETING_PAGES.filter(
  (p) => p.indexable,
).map((p) => p.path);

export const ANALYTICS_EVENTS = {
  primaryCtaClick: "marketing:primary_cta_click",
  secondaryCtaClick: "marketing:secondary_cta_click",
  pricingPlanViewed: "marketing:pricing_plan_viewed",
  walkthroughFormStarted: "marketing:walkthrough_form_started",
  walkthroughFormSubmitted: "marketing:walkthrough_form_submitted",
  featureCtaClick: "marketing:feature_cta_click",
  resourceCtaClick: "marketing:resource_cta_click",
  filmPlay: "marketing:film_play",
} as const;
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[keyof typeof ANALYTICS_EVENTS];
