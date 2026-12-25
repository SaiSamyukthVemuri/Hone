import type { FirstVisitCardStatus } from "@/lib/booking/first-visit-card";
import type { NewClientBlockerKey, NewClientReadiness, ReadinessAuthority } from "@/lib/booking/new-client-readiness";
import type { ConnectCapability } from "@/lib/payments/payment-status-presenter";
import { hasAftercare, type LaunchStudioFacts } from "@/lib/settings/launch-completion";

export const SETUP_STEP_KEYS = ["studio", "services", "hours", "policies", "payments", "messages", "test_booking"] as const;
export type SetupStepKey = (typeof SETUP_STEP_KEYS)[number];

export const SETUP_STEP_TITLE: Readonly<Record<SetupStepKey, string>> = {
  studio: "Studio details",
  services: "Services",
  hours: "Hours",
  policies: "Policies",
  payments: "Payments",
  messages: "Messages",
  test_booking: "First test booking",
};

export function isSetupStepKey(value: unknown): value is SetupStepKey {
  return typeof value === "string" && (SETUP_STEP_KEYS as readonly string[]).includes(value);
}

export type SetupStepStatus = "done" | "todo" | "waiting" | "unavailable" | "skipped" | "unknown";

export type SetupStep = {
  key: SetupStepKey;
  title: string;
  status: SetupStepStatus;
  detail: string;
  action: string;
  href: string | null;
  newTab: boolean;
  optional: boolean;
};

export type SetupGuide = {
  steps: SetupStep[];
  next: SetupStep | null;
  heldUpBy: SetupStep | null;
  doneCount: number;
  totalCount: number;
  complete: boolean;
};

export type SetupPayments = ConnectCapability | "in_review" | "unavailable";

export type SetupGuideFacts = {
  readiness: NewClientReadiness | null;
  activeServices: number | null;
  hasOpenDay: boolean | null;
  studio: LaunchStudioFacts;
  payments: SetupPayments;
  paymentsSkipped: boolean;
  card: "not_required" | FirstVisitCardStatus;
  appointments: number | null;
  bookingPageHref: string | null;
  timezonePending?: boolean;
};

type Draft = Pick<SetupStep, "status" | "detail" | "action" | "href"> & { newTab?: boolean; optional?: boolean };

const STUDIO_BLOCKERS: readonly NewClientBlockerKey[] = ["studio_name", "booking_link", "booking_settings"];

const nonEmpty = (text: string | null | undefined): boolean => typeof text === "string" && text.trim().length > 0;

const done = (detail: string, href: string): Draft => ({ status: "done", detail, action: "Open", href });
const unknown = (detail: string, href: string): Draft => ({ status: "unknown", detail, action: "Open", href });

function reader(readiness: NewClientReadiness | null) {
  const blockers = readiness?.status === "not_ready" ? readiness.blockers : [];
  const unread: readonly ReadinessAuthority[] = !readiness || readiness.status === "ready" ? [] : readiness.unavailable;
  return {
    blocker: (key: NewClientBlockerKey) => blockers.find((b) => b.key === key) ?? null,
    unread: (authority: ReadinessAuthority) => readiness === null || unread.includes(authority),
  };
}

function studioStep(f: SetupGuideFacts): Draft {
  const r = reader(f.readiness);
  const href = "/settings/studio/details";
  if (!f.readiness) return unknown("We could not check your studio details just now.", href);
  const blocker = STUDIO_BLOCKERS.map(r.blocker).find((b) => b !== null);
  if (blocker) return { status: "todo", detail: blocker.label, action: "Finish studio details", href: blocker.href };
  if (f.timezonePending) return { status: "todo", detail: "Confirm your studio's time zone.", action: "Confirm time zone", href: "/dashboard?setup=resume" };
  return done("Your name, booking link and time zone are set.", href);
}

function servicesStep(f: SetupGuideFacts): Draft {
  const r = reader(f.readiness);
  const href = "/settings/services";
  const missing = r.blocker("consultation_service");
  if (f.activeServices === 0) {
    return { status: "todo", detail: "Add the first service clients can book.", action: "Add a service", href };
  }
  if (missing) {
    return { status: "todo", detail: "Add a consultation that new clients can book.", action: "Add a consultation", href: missing.href };
  }
  if (f.activeServices === null || r.unread("services")) return unknown("We could not check your services just now.", href);
  return done("Clients have something to book.", href);
}

function hoursStep(f: SetupGuideFacts): Draft {
  const r = reader(f.readiness);
  const href = "/settings/availability";
  const closed = r.blocker("admission_closed") !== null;
  if (r.blocker("availability") || (closed && f.hasOpenDay === false)) {
    return { status: "todo", detail: "Open the days and times you see clients.", action: "Set your hours", href };
  }
  if (r.blocker("bookable_window")) {
    return { status: "todo", detail: "No open time is long enough for a consultation. Open a longer time.", action: "Fix your hours", href };
  }
  if (r.unread("availability") || (closed && f.hasOpenDay === null)) return unknown("We could not check your hours just now.", href);
  return done("Your weekly hours are set.", href);
}

function policiesStep(f: SetupGuideFacts): Draft {
  const r = reader(f.readiness);
  const href = "/settings/forms/cancellation-policy";
  const consent = r.blocker("treatment_consent");
  if (consent) {
    return { status: "todo", detail: "Create your treatment consent form and make it live.", action: "Set up consent", href: consent.href };
  }
  if (f.card === "form_needed") {
    return { status: "todo", detail: "Clients must save a card to book. Keep one card authorization form live so they can.", action: "Set up card form", href: "/settings/consent" };
  }
  const cancellation = nonEmpty(f.studio.cancellation_policy_text);
  const noShow = nonEmpty(f.studio.no_show_policy_text);
  if (!cancellation || !noShow) {
    const missing = !cancellation && !noShow ? "cancellation and no-show policies" : cancellation ? "no-show policy" : "cancellation policy";
    return { status: "todo", detail: `Write your ${missing}.`, action: "Write your policies", href };
  }
  if (r.unread("treatment_consent")) return unknown("We could not check your consent form just now.", "/settings/consent");
  return done("Consent, cancellation and no-show policies are set.", href);
}

const PAYMENTS_HREF = "/settings/payments/setup";
const CARD_HREF = "/settings/payments/card-on-file";

function paymentsStep(f: SetupGuideFacts): Draft {
  const optional = f.card === "not_required";
  const step = (status: SetupStepStatus, detail: string, action = "Open"): Draft => ({ status, detail, action, href: PAYMENTS_HREF, optional });
  if (f.payments === "ready" && f.card === "unknown") return { ...step("unknown", "Stripe is connected. We could not check saved cards just now."), href: CARD_HREF };
  if (f.payments === "ready" && f.card === "unavailable") return { ...step("unavailable", "Stripe is connected, but clients cannot save a card yet. Contact support."), href: CARD_HREF };
  if (f.payments === "ready") return step("done", "Stripe is connected.");
  if (f.payments === "unknown") return step("unknown", "We could not check your payments just now.");
  if (f.payments === "unavailable") return step("unavailable", "Payments are not available for this studio yet.");
  if (f.payments === "charges_disabled") return step("unavailable", "Stripe has not approved this account. Open Payments to see why.");
  if (f.paymentsSkipped && optional) return step("skipped", "You chose to do this later. Bookings work without it.");
  if (f.payments === "in_review") return step("waiting", "Started. Stripe may be checking your details. Open Payments to continue or refresh.");
  if (f.payments === "charges_enabled_payouts_pending") return step("todo", "Add your bank details so Stripe can pay you.", "Finish payments");
  if (f.payments === "onboarding_started") return step("todo", "Stripe needs a few more details.", "Finish payments");
  return step("todo", optional ? "Connect Stripe to take cards. Bookings work without it." : "Connect Stripe. Clients need a saved card to book.", "Connect payments");
}

function messagesStep(f: SetupGuideFacts): Draft {
  if (f.studio.send_confirmation_emails !== true) {
    return { status: "todo", detail: "Turn on the confirmation email. It carries the intake form.", action: "Turn on emails", href: "/settings/studio/email" };
  }
  if (!hasAftercare(f.studio)) {
    return { status: "todo", detail: "Write the aftercare text clients get after a visit.", action: "Write aftercare", href: "/settings/forms/postcare" };
  }
  return done("Confirmation emails and aftercare are ready.", "/settings/studio/email");
}

function testBookingStep(f: SetupGuideFacts, before: Record<"studio" | "services" | "hours", Draft>): Draft {
  if (f.appointments === null) return unknown("We could not check your calendar just now.", "/calendar");
  if (f.appointments > 0) return done("Your calendar has its first booking.", "/calendar");
  const waiting = (detail: string, href: string | null = null): Draft => ({ status: "waiting", detail, action: "See what is missing", href });
  const missing = (["studio", "services", "hours"] as const).filter((key) => before[key].status !== "done");
  if (missing.length > 0) return waiting(`Opens after ${missing.map((key) => SETUP_STEP_TITLE[key].toLowerCase()).join(" and ")}.`);
  if (f.card === "unknown") return unknown("We could not check saved cards just now.", CARD_HREF);
  if (f.card === "form_needed" || f.card === "unavailable") return waiting("Clients must save a card to book, and cards are not ready yet.", CARD_HREF);
  if (f.bookingPageHref && f.readiness?.status === "ready") {
    return { status: "todo", detail: "Book as a client would. Use an email address of your own.", action: "Open your booking page", href: f.bookingPageHref, newTab: true };
  }
  return { status: "todo", detail: "Add a practice visit for yourself on the calendar.", action: "Open the calendar", href: "/calendar" };
}

export function buildSetupGuide(f: SetupGuideFacts, wizardStep: SetupStepKey | null = null): SetupGuide {
  const studio = studioStep(f);
  const services = servicesStep(f);
  const hours = hoursStep(f);
  const drafts: Record<SetupStepKey, Draft> = {
    studio,
    services,
    hours,
    policies: policiesStep(f),
    payments: paymentsStep(f),
    messages: messagesStep(f),
    test_booking: testBookingStep(f, { studio, services, hours }),
  };
  const steps = SETUP_STEP_KEYS.map((key): SetupStep => ({ key, title: SETUP_STEP_TITLE[key], newTab: false, optional: false, ...drafts[key] }));
  const wizardChoice = steps.find((s) => s.key === wizardStep && s.status === "todo");
  const next = wizardChoice ?? steps.find((s) => s.status === "todo") ?? null;
  const stuck = steps.find((s) => !s.optional && s.href !== null && (s.status === "unavailable" || s.status === "waiting"));
  return {
    steps,
    next,
    heldUpBy: next ? null : (stuck ?? null),
    doneCount: steps.filter((s) => s.status === "done").length,
    totalCount: steps.length,
    complete: steps.every((s) => s.optional || s.status === "done"),
  };
}

export function setupStepAfter(guide: SetupGuide, key: SetupStepKey): SetupStep | null {
  return guide.steps.slice(SETUP_STEP_KEYS.indexOf(key) + 1).find((s) => s.status === "todo") ?? null;
}

export const SETUP_PARAM = "setup";

export function setupStepHref(step: SetupStep): string | null {
  if (!step.href?.startsWith("/settings/")) return step.href;
  return `${step.href}?${SETUP_PARAM}=${step.key}`;
}

export type ContinueTarget = { kind: "open"; step: SetupStep } | { kind: "unfinished"; step: SetupStep } | { kind: "overview" };

export function continueFrom(guide: SetupGuide, from: { key: SetupStepKey; path: string } | null): ContinueTarget {
  const open = (step: SetupStep | null): ContinueTarget => (step ? { kind: "open", step } : { kind: "overview" });
  if (!from) return open(guide.next);
  const current = guide.steps.find((s) => s.key === from.key);
  if (current?.status === "todo" && !current.optional && current.href === from.path) return { kind: "unfinished", step: current };
  const { next } = guide;
  const passedOptional = next?.optional === true && SETUP_STEP_KEYS.indexOf(next.key) <= SETUP_STEP_KEYS.indexOf(from.key);
  return open(passedOptional ? setupStepAfter(guide, from.key) : next);
}
