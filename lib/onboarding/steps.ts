export type OnboardingStepKey =
  | "welcome"
  | "timezone"
  | "service"
  | "availability"
  | "booking"
  | "payments"
  | "done";

export const ONBOARDING_STEP_ORDER: OnboardingStepKey[] = [
  "welcome",
  "timezone",
  "service",
  "availability",
  "booking",
  "payments",
  "done",
];

export const REQUIRED_STEP_KEYS: OnboardingStepKey[] = [
  "timezone",
  "service",
  "availability",
  "booking",
];

export type OnboardingStepKind = "intro" | "confirm" | "data" | "optional" | "success";

export type OnboardingStepDef = {
  key: OnboardingStepKey;
  title: string;
  blurb: string;
  kind: OnboardingStepKind;
  cta: { label: string; href: string } | null;
  optional?: boolean;
};

export const ONBOARDING_STEPS: Record<OnboardingStepKey, OnboardingStepDef> = {
  welcome: {
    key: "welcome",
    title: "Studio details",
    blurb:
      "Your address appears on your booking page and in appointment emails. Leave it blank to keep it private.",
    kind: "intro",
    cta: null,
  },
  timezone: {
    key: "timezone",
    title: "Confirm your studio's timezone",
    blurb:
      "Bookings, reminders and billing deadlines use this timezone.",
    kind: "confirm",
    cta: null,
  },
  service: {
    key: "service",
    title: "Create your first service",
    blurb:
      "Clients need a service to book.",
    kind: "data",
    cta: { label: "Create a service", href: "/settings/services" },
  },
  availability: {
    key: "availability",
    title: "Set your availability",
    blurb:
      "Choose when clients can book.",
    kind: "data",
    cta: { label: "Configure availability", href: "/settings/availability" },
  },
  booking: {
    key: "booking",
    title: "Your booking page is live",
    blurb:
      "Preview your page or copy the booking link.",
    kind: "data",
    cta: { label: "Booking settings", href: "/settings/booking" },
  },
  payments: {
    key: "payments",
    title: "Connect payments (optional)",
    blurb:
      "Bookings work without Stripe. Connect it when you're ready to take payment for cancellations or services.",
    kind: "optional",
    cta: { label: "Connect Stripe", href: "/settings/payments" },
    optional: true,
  },
  done: {
    key: "done",
    title: "You're ready",
    blurb:
      "You can now accept bookings.",
    kind: "success",
    cta: null,
  },
};

export type OnboardingBookingReadiness =
  | { state: "ready" }
  | { state: "blocked"; next: { label: string; href: string } | null }
  | { state: "unknown" };

export type OnboardingSignals = {
  studioName: string;
  hasSlug: boolean;
  hasService: boolean;
  hasAvailability: boolean;
  isPubliclyBookable: boolean;
  bookingReadiness: OnboardingBookingReadiness;
  paymentsReady: boolean;
  publicBookingUrl: string;
  studioTimezone: string | null;
  timezoneChoices: string[];
};

export type OnboardingPersisted = {
  currentStep: string;
  completedSteps: string[];
  skippedSteps: string[];
  dismissedAt: string | null;
  completedAt: string | null;
  celebratedAt: string | null;
};

export type OnboardingStepStatus = "done" | "todo" | "skipped";

export type OnboardingStepState = OnboardingStepDef & {
  status: OnboardingStepStatus;
  resolvedHref: string | null;
};

export type OnboardingModel = {
  steps: OnboardingStepState[];
  currentStep: OnboardingStepKey;
  doneCount: number;
  totalCount: number;
  requiredComplete: boolean;
  isComplete: boolean;
  shouldCelebrate: boolean;
  dismissed: boolean;
  publicBookingUrl: string;
  timezone: { current: string | null; choices: string[] };
  timezoneUnconfirmed: boolean;
};

function isDataStepDone(
  key: OnboardingStepKey,
  s: OnboardingSignals,
): boolean {
  switch (key) {
    case "service":
      return s.hasService;
    case "availability":
      return s.hasAvailability;
    case "booking":
      return s.isPubliclyBookable && s.bookingReadiness.state === "ready";
    default:
      return false;
  }
}

const NOT_DONE_BOOKING_TITLE = "Get your booking page ready";

function unfinishedBookingStep(
  def: OnboardingStepDef,
  s: OnboardingSignals,
): Pick<OnboardingStepState, "title" | "blurb" | "cta" | "resolvedHref"> {
  const r = s.bookingReadiness;
  if (r.state === "blocked") {
    return {
      title: NOT_DONE_BOOKING_TITLE,
      blurb: `Your booking page is not ready for new clients yet. ${r.next?.label ?? ""}`.trim(),
      cta: r.next ? { label: "Open setup", href: r.next.href } : def.cta,
      resolvedHref: r.next?.href ?? def.cta?.href ?? null,
    };
  }
  if (r.state === "unknown") {
    return {
      title: NOT_DONE_BOOKING_TITLE,
      blurb: "We could not check your booking setup just now. Reload to try again.",
      cta: null,
      resolvedHref: null,
    };
  }
  return { title: NOT_DONE_BOOKING_TITLE, blurb: def.blurb, cta: def.cta, resolvedHref: def.cta?.href ?? null };
}

function stepStatus(
  def: OnboardingStepDef,
  s: OnboardingSignals,
  p: OnboardingPersisted,
): OnboardingStepStatus {
  switch (def.key) {
    case "welcome":
      return p.completedSteps.includes("welcome") ? "done" : "todo";
    case "timezone":
      return p.completedSteps.includes("timezone") || p.completedAt ? "done" : "todo";
    case "service":
    case "availability":
    case "booking":
      return isDataStepDone(def.key, s) ? "done" : "todo";
    case "payments":
      if (s.paymentsReady) return "done";
      if (p.skippedSteps.includes("payments")) return "skipped";
      return "todo";
    case "done":
      return p.completedAt ? "done" : "todo";
    default:
      return "todo";
  }
}

function clampStep(candidate: string): OnboardingStepKey | null {
  return (ONBOARDING_STEP_ORDER as string[]).includes(candidate)
    ? (candidate as OnboardingStepKey)
    : null;
}

export function buildOnboardingModel(
  signals: OnboardingSignals,
  persisted: OnboardingPersisted,
): OnboardingModel {
  const steps: OnboardingStepState[] = ONBOARDING_STEP_ORDER.map((key) => {
    const def = ONBOARDING_STEPS[key];
    const status = stepStatus(def, signals, persisted);
    const resolvedHref =
      key === "booking" && signals.publicBookingUrl
        ? signals.publicBookingUrl
        : (def.cta?.href ?? null);
    if (key === "booking" && status !== "done") return { ...def, ...unfinishedBookingStep(def, signals), status };
    return { ...def, status, resolvedHref };
  });

  const stepByKey = new Map(steps.map((st) => [st.key, st]));
  const doneCount = steps.filter((st) => st.status === "done").length;
  const requiredComplete = REQUIRED_STEP_KEYS.every(
    (k) => stepByKey.get(k)?.status === "done",
  );
  const bookingUnread = signals.bookingReadiness.state === "unknown" && signals.isPubliclyBookable;
  const isComplete = (requiredComplete || bookingUnread) && !!persisted.completedAt;
  const shouldCelebrate = requiredComplete && !persisted.celebratedAt;

  const persistedStep = clampStep(persisted.currentStep);
  const timezonePending =
    stepByKey.get("welcome")?.status === "done" &&
    stepByKey.get("timezone")?.status === "todo";
  const firstTodo = steps.find(
    (st) => st.status === "todo" && st.key !== "done",
  );
  const persistedUsable =
    persistedStep && stepByKey.get(persistedStep)?.status === "todo"
      ? persistedStep
      : null;
  const currentStep: OnboardingStepKey = timezonePending
    ? "timezone"
    : (persistedUsable ?? firstTodo?.key ?? "done");

  return {
    steps,
    currentStep,
    doneCount,
    totalCount: ONBOARDING_STEP_ORDER.length,
    requiredComplete,
    isComplete,
    shouldCelebrate,
    dismissed: !!persisted.dismissedAt,
    publicBookingUrl: signals.publicBookingUrl,
    timezone: { current: signals.studioTimezone, choices: signals.timezoneChoices },
    timezoneUnconfirmed: stepByKey.get("timezone")?.status !== "done",
  };
}
