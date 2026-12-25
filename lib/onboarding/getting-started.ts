import { createClient } from "@/lib/supabase/server";
import { inferStripeLivemode } from "@/lib/stripe/server";
import { getActiveServices } from "@/lib/booking/queries";
import { getNewClientAdmissionMode } from "@/lib/booking/new-client-admission";
import { bookingPageSignal, type BookingPageSignal } from "@/lib/booking/new-client-readiness";
import { getStudioWideDefaultsSafe } from "@/lib/booking/studio-wide-availability";
import {
  CONSENT_SETTINGS_HREF,
  getTreatmentConsentReadiness,
} from "@/lib/consent/launch-readiness";
import { hasAnyReaction } from "@/lib/sessions/reaction-unified";

export type ChecklistStatus = "done" | "todo" | "review";

export type ChecklistItem = {
  key: string;
  label: string;
  explanation: string;
  status: ChecklistStatus;
  href: string | null;
};

export type ChecklistSection = {
  key: string;
  title: string;
  items: ChecklistItem[];
};

export type GettingStarted = {
  sections: ChecklistSection[];
  autoDone: number;
  autoTotal: number;
};

export type GettingStartedSignals = {
  studioName: string;
  practitionerName: string;
  bookingPage: BookingPageSignal;
  activeServices: number;
  appointments: number;
  clients: number;
  sessions: number;
  treatmentAreas: number;
  hasFrequency: boolean;
  hasProbe: boolean;
  hasProbeLot: boolean;
  hasReactionOrTolerance: boolean;
  hasNextVisitNote: boolean;
  liveTreatmentConsent: boolean | null;
  sterileItems: number;
  disinfectants: number;
  paymentAttempts: number | null;
  runtimeLivemode: boolean;
  nextStepSignalsAvailable: boolean;
};

export const SETUP_GUIDE_COVERS: ReadonlySet<string> = new Set([
  "studio-profile",
  "services",
  "booking-page",
  "test-booking",
  "treatment-consent",
  "emails-review",
  "test-payments",
  "payments-used",
  "payment-mode",
  "legal-approved",
  "stripe-connect",
]);

export function withoutSetupGuideItems(checklist: GettingStarted): GettingStarted {
  const sections = checklist.sections
    .map((section) => ({ ...section, items: section.items.filter((i) => !SETUP_GUIDE_COVERS.has(i.key)) }))
    .filter((section) => section.items.length > 0);
  const counted = sections.flatMap((section) => section.items).filter((i) => i.status !== "review");
  return { sections, autoDone: counted.filter((i) => i.status === "done").length, autoTotal: counted.length };
}

export function isGettingStartedComplete(
  checklist: Pick<GettingStarted, "autoDone" | "autoTotal">,
): boolean {
  return checklist.autoTotal > 0 && checklist.autoDone === checklist.autoTotal;
}

export function checklistLinkDestination(href: string): string {
  const path = href.split("?")[0];
  if (path === "/calendar") return "calendar";
  if (path === "/clients") return "clients";
  if (path === "/dashboard") return "dashboard";
  if (path === "/records" || path.startsWith("/records/")) return "records";
  if (path === "/settings/profile") return "profile settings";
  if (path === "/settings/services") return "services";
  if (path === "/settings/booking" || path.startsWith("/settings/booking/")) return "booking settings";
  if (path === "/settings/availability") return "availability";
  if (path === "/settings/payments") return "payment settings";
  if (path === "/settings/consent") return "consent settings";
  if (path === "/settings/studio/email") return "email settings";
  return "this step";
}

function auto(
  key: string,
  label: string,
  explanation: string,
  done: boolean,
  href: string | null,
): ChecklistItem {
  return { key, label, explanation, status: done ? "done" : "todo", href };
}

function review(
  key: string,
  label: string,
  explanation: string,
  href: string | null,
): ChecklistItem {
  return { key, label, explanation, status: "review", href };
}

export function legacyChecklistMayOfferNextStep(opts: {
  isOwner: boolean;
  onboardingV2Enabled?: boolean | null;
  signalsAvailable: boolean;
}): boolean {
  if (!opts.isOwner) return false;
  if (!opts.signalsAvailable) return false;
  return opts.onboardingV2Enabled !== true;
}

export function nextSetupStep(checklist: GettingStarted): ChecklistItem | null {
  for (const section of checklist.sections) {
    for (const item of section.items) {
      if (item.status !== "todo") continue;
      if (item.href === null) continue;
      return item;
    }
  }
  return null;
}

export function buildGettingStarted(
  s: GettingStartedSignals,
): GettingStarted {
  const sections: ChecklistSection[] = [
    {
      key: "basics",
      title: "Studio basics",
      items: [
        auto(
          "studio-profile",
          "Studio profile exists",
          `Your studio (${s.studioName}) is set up.`,
          s.studioName.trim().length > 0,
          "/settings/profile",
        ),
        auto(
          "practitioner-profile",
          "Practitioner profile exists",
          "Your name shows on sessions and records.",
          s.practitionerName.trim().length > 0,
          "/settings/profile",
        ),
        auto(
          "services",
          "Services created",
          "Clients book from your service menu.",
          s.activeServices > 0,
          "/settings/services",
        ),
        s.bookingPage.state === "unknown"
          ? review(
              "booking-page",
              "Booking page available",
              "Couldn't check your opening hours just now. Open Availability to confirm.",
              "/settings/availability",
            )
          : s.bookingPage.state === "closed"
          ? review(
              "booking-page",
              "Booking page available",
              "This studio is not accepting new clients, so they cannot book from this page.",
              "/settings/booking/link",
            )
          : auto(
              "booking-page",
              "Booking page available",
              s.bookingPage.state === "blocked"
                ? s.bookingPage.label
                : "Your booking link, a consultation service and an open day are set up.",
              s.bookingPage.state === "ready",
              s.bookingPage.state === "blocked" ? s.bookingPage.href : "/settings/booking",
            ),
      ],
    },
    {
      key: "booking",
      title: "Booking and intake",
      items: [
        auto(
          "test-booking",
          "Test booking created",
          "Book a test appointment to see the client experience.",
          s.appointments > 0,
          "/calendar",
        ),
        review(
          "intake-review",
          "Intake form reviewed",
          "Open a test intake and check the questions fit your practice.",
          "/clients",
        ),
        s.liveTreatmentConsent === null
          ? review(
              "treatment-consent",
              "Treatment consent form",
              "Couldn't check your consent forms just now. Open Consent forms to confirm one is live.",
              CONSENT_SETTINGS_HREF,
            )
          : auto(
              "treatment-consent",
              "Treatment consent form is live",
              "Without a live treatment consent form, the intake asks new clients for no consent.",
              s.liveTreatmentConsent,
              CONSENT_SETTINGS_HREF,
            ),
        review(
          "emails-review",
          "Confirmation/reminder emails reviewed",
          "Check the wording on a test booking's confirmation and reminders.",
          "/settings/studio/email",
        ),
      ],
    },
    {
      key: "charting",
      title: "Charting workflow",
      items: [
        auto(
          "test-client",
          "Create a test client",
          "A practice client keeps real records clean.",
          s.clients > 0,
          "/clients",
        ),
        auto(
          "test-session",
          "Add a test session",
          "Log a session from the client profile.",
          s.sessions > 0,
          "/clients",
        ),
        auto(
          "treatment-area",
          "Add a treatment area",
          "Charting is per treatment area.",
          s.treatmentAreas > 0,
          "/clients",
        ),
        auto(
          "frequency",
          "Record machine frequency",
          "Sticky: your last-used frequency pre-fills new areas.",
          s.hasFrequency,
          "/clients",
        ),
        auto(
          "probe",
          "Record probe",
          "Pick the probe from the catalog.",
          s.hasProbe,
          "/clients",
        ),
        auto(
          "probe-lot",
          "Record probe lot/batch number",
          "Feeds procedure records and lot traceability.",
          s.hasProbeLot,
          "/clients",
        ),
        auto(
          "reaction-tolerance",
          "Add reaction/tolerance",
          "Builds the client's treatment memory.",
          s.hasReactionOrTolerance,
          "/clients",
        ),
        auto(
          "next-visit",
          "Add a For next visit note",
          "Shows in Before today at the next appointment.",
          s.hasNextVisitNote,
          "/clients",
        ),
      ],
    },
    {
      key: "records",
      title: "Record Keeping",
      items: [
        auto(
          "sterile-item",
          "Add at least one Sterile Item record",
          "Record purchased probe boxes with lot and expiry.",
          s.sterileItems > 0,
          "/records?section=sterile",
        ),
        auto(
          "disinfectant",
          "Add at least one Disinfectant record",
          "Record prepared disinfectants and discard dates.",
          s.disinfectants > 0,
          "/records?section=disinfectants",
        ),
        review(
          "exposure-review",
          "Review the Exposure Incident log",
          "Know where to record an accidental exposure.",
          "/records?section=incidents",
        ),
        review(
          "procedure-review",
          "Review Client Procedure Records",
          "Generated from your sessions; gaps show as Not recorded.",
          "/records?section=procedures",
        ),
        review(
          "print-test",
          "Test Print / Export",
          "Open a section and print or save as PDF.",
          "/records/print?section=sterile",
        ),
        review(
          "trace-test",
          "Test Lot Traceability",
          "Trace a lot number to see where it was used.",
          "/records?section=sterile",
        ),
      ],
    },
    {
      key: "daily",
      title: "Daily workflow",
      items: [
        review(
          "daily-dashboard",
          "Review the Dashboard",
          "Appointments, service value, and action items.",
          "/dashboard",
        ),
        review(
          "daily-today",
          "Review Today appointments",
          "Each row carries a Before today preview.",
          "/dashboard",
        ),
        review(
          "daily-before-today",
          "Open the full Before today card",
          "On the client Overview before starting a client.",
          "/clients",
        ),
        review(
          "daily-intelligence",
          "Review Treatment Intelligence",
          "Recorded treatment history per client.",
          "/clients",
        ),
        review(
          "daily-attention",
          "Check Clients needing attention",
          "Recorded watch notes and next-visit plans.",
          "/dashboard",
        ),
      ],
    },
    {
      key: "payments",
      title: "Payments",
      items: [
        s.paymentAttempts === null
          ? review(
              s.runtimeLivemode ? "payments-used" : "test-payments",
              s.runtimeLivemode
                ? "Payments available (live)"
                : "Test-mode payments available",
              "Payment activity is shown to the studio owner only.",
              null,
            )
          : auto(
              s.runtimeLivemode ? "payments-used" : "test-payments",
              s.runtimeLivemode
                ? "Payments available (live)"
                : "Test-mode payments available",
              s.runtimeLivemode
                ? "Prepare and run charges from a session against a saved, authorized card."
                : "Prepare and run test charges from a session.",
              s.paymentAttempts > 0,
              null,
            ),
        s.runtimeLivemode
          ? auto(
              "payment-mode",
              "Live payments enabled",
              "This deployment runs in Stripe live mode. Studio readiness is shown in Settings \u2192 Payments.",
              true,
              "/settings/payments",
            )
          : review(
              "payment-mode",
              "Live payments are off in this environment",
              "This environment runs in Stripe test mode. No real cards can be charged here.",
              "/settings/payments",
            ),
        auto(
          "legal-approved",
          "Legal/accounting review",
          "Lawyer-approved payment copy is live (receipts and card authorization).",
          true,
          null,
        ),
        review(
          "stripe-connect",
          "Stripe Connect (per studio)",
          "Connect status, payouts, and live/test readiness are shown in Settings \u2192 Payments.",
          "/settings/payments",
        ),
      ],
    },
  ];

  const autoItems = sections.flatMap((sec) =>
    sec.items.filter((i) => i.status !== "review"),
  );
  return {
    sections,
    autoDone: autoItems.filter((i) => i.status === "done").length,
    autoTotal: autoItems.length,
  };
}

const BLOCK_SIGNAL_CAP = 500;
const NOTE_SIGNAL_CAP = 200;
const EMBEDDED_ROW_CEILING = 1_000;

export async function getGettingStartedSignals(
  studio: { id: string; name: string; slug: string | null },
  practitionerName: string,
  opts: { viewerIsOwner: boolean },
): Promise<GettingStartedSignals> {
  const supabase = await createClient();
  const firstRow = (table: string) =>
    supabase.from(table).select("id").eq("studio_id", studio.id).limit(1);

  const [
    services,
    appointments,
    clients,
    sterile,
    disinfectants,
    payments,
    treatmentConsent,
    blocksRes,
    notesRes,
    availability,
  ] = await Promise.all([
    getActiveServices(studio.id),
    firstRow("appointments"),
    firstRow("clients"),
    firstRow("record_keeping_sterile_items"),
    firstRow("record_keeping_disinfectants"),
    opts.viewerIsOwner
      ? supabase
          .from("payment_charge_attempts")
          .select("id")
          .eq("studio_id", studio.id)
          .eq("stripe_livemode", inferStripeLivemode())
          .limit(1)
      : Promise.resolve(null),
    getTreatmentConsentReadiness(studio.id),
    supabase
      .from("session_blocks")
      .select(
        "machine_frequency, probe_label, probe_key, probe_lot_number, reaction_type, tolerance_rating",
      )
      .eq("studio_id", studio.id)
      .is("deleted_at", null)
      .limit(BLOCK_SIGNAL_CAP + 1),
    supabase
      .from("sessions")
      .select("id, next_session_note")
      .eq("studio_id", studio.id)
      .is("deleted_at", null)
      .order("started_at", { ascending: false })
      .limit(NOTE_SIGNAL_CAP + 1),
    getStudioWideDefaultsSafe(supabase, studio.id).then(
      (days) => ({ ok: true, days }) as const,
      () => ({ ok: false }) as const,
    ),
  ]);

  const blockRows = blocksRes.data;
  const noteRows = notesRes.data;

  const blocksTruncated = (blockRows?.length ?? 0) > BLOCK_SIGNAL_CAP;
  const notesTruncated = (noteRows?.length ?? 0) > NOTE_SIGNAL_CAP;

  const blocks = (blockRows ?? []) as Array<{
    machine_frequency: string | null;
    probe_label: string | null;
    probe_key: string | null;
    probe_lot_number: string | null;
    reaction_type: string | null;
    tolerance_rating: number | null;
  }>;

  const reactionOnBlock = blocks.some(
    (b) => b.tolerance_rating != null || hasAnyReaction(b.reaction_type, []),
  );
  const chipsRes =
    reactionOnBlock || blocks.length === 0
      ? null
      : await supabase
          .from("session_blocks")
          .select("electrolysis_entries(observation_chips, deleted_at)")
          .eq("studio_id", studio.id)
          .is("deleted_at", null)
          .limit(BLOCK_SIGNAL_CAP + 1);
  const chipRows = (chipsRes?.data ?? []) as Array<{
    electrolysis_entries:
      | Array<{ observation_chips: unknown; deleted_at: string | null }>
      | null;
  }>;

  const reactionRowsClipped = chipRows.some(
    (b) => (b.electrolysis_entries?.length ?? 0) >= EMBEDDED_ROW_CEILING,
  );

  const setup = bookingPageSignal({ slug: studio.slug, services: { ok: true, services }, availability });
  const admission = setup.state === "blocked" && studio.slug?.trim() ? await getNewClientAdmissionMode(studio) : null;
  const bookingPage: BookingPageSignal = admission?.ok && admission.mode === "closed" ? { state: "closed" } : setup;

  const nextStepSignalsAvailable =
    bookingPage.state !== "unknown" &&
    !appointments.error &&
    !clients.error &&
    !sterile.error &&
    !disinfectants.error &&
    (payments === null || !payments.error) &&
    !blocksRes.error &&
    !chipsRes?.error &&
    !notesRes.error &&
    !blocksTruncated &&
    !notesTruncated &&
    !reactionRowsClipped &&
    treatmentConsent.ok;

  const notes = (noteRows ?? []) as Array<{
    next_session_note: string | null;
  }>;

  return {
    studioName: studio.name,
    practitionerName,
    bookingPage,
    activeServices: services.length,
    appointments: appointments.data?.length ?? 0,
    clients: clients.data?.length ?? 0,
    sessions: notes.length,
    treatmentAreas: blocks.length,
    hasFrequency: blocks.some((b) => !!b.machine_frequency),
    hasProbe: blocks.some((b) => !!b.probe_label || !!b.probe_key),
    hasProbeLot: blocks.some((b) => !!b.probe_lot_number?.trim()),
    hasReactionOrTolerance:
      reactionOnBlock ||
      chipRows.some((b) =>
        hasAnyReaction(
          null,
          (b.electrolysis_entries ?? [])
            .filter((e) => e.deleted_at == null)
            .map((e) => e.observation_chips),
        ),
      ),
    hasNextVisitNote: notes.some((n) => !!n.next_session_note?.trim()),
    liveTreatmentConsent: treatmentConsent.ok ? treatmentConsent.ready : null,
    sterileItems: sterile.data?.length ?? 0,
    disinfectants: disinfectants.data?.length ?? 0,
    paymentAttempts: payments === null ? null : (payments.data?.length ?? 0),
    runtimeLivemode: inferStripeLivemode(),
    nextStepSignalsAvailable,
  };
}

export async function readGettingStartedComplete(
  studio: { id: string; name: string; slug: string | null },
  practitionerName: string,
  opts: { viewerIsOwner: boolean },
): Promise<boolean> {
  try {
    const signals = await getGettingStartedSignals(studio, practitionerName, opts);
    if (signals.liveTreatmentConsent === null || signals.bookingPage.state === "unknown") return false;
    return isGettingStartedComplete(buildGettingStarted(signals));
  } catch {
    return false;
  }
}
