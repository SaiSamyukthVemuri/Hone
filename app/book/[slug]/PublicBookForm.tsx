"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import type { Service } from "@/lib/types/database";
import type { PractitionerChoice } from "@/lib/booking/practitioner-choice";
import {
  formatServiceLabel,
  groupServicesByModality,
} from "@/lib/booking/format";
import { clientOnlineBookingDisabledMessage } from "@/lib/booking/client-self-service-policy";
import { UNAVAILABLE_PUBLIC_BOOKING_MESSAGE } from "@/lib/booking/readiness";
// The CLIENT-SAFE module: new-client-admission.ts is `server-only`, and this
// is a "use client" component. Same function, same canonical decision.
import {
  publicBookFormSurface,
  publicBookingProgress,
  type PublicBookingProgress,
} from "@/lib/booking/new-client-admission-surface";
import { isConsultationService } from "@/lib/booking/consultation";
import {
  pushAvailabilityHistory,
  popAvailabilityHistory,
} from "@/lib/booking/availability-history";
import { MARKETING_CONSENT_FIELD } from "@/lib/booking/marketing-consent";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { REFERRAL_SOURCE_OPTIONS } from "@/lib/booking/referral-source";
import {
  buildBookingConfirmationCopy,
  type ConfirmationEmailStatus,
} from "@/lib/booking/confirmation-presentation";
import {
  fetchNextAvailableDateAction,
  fetchPublicSlotsAction,
  publicBookAppointmentAction,
} from "./actions";
import { NewClientWaitlistForm } from "./NewClientWaitlistForm";

// Public booking new/existing split. The first-step choice is
// strictly local state and never hits the server: until the visitor
// picks one, no slot lookup, no client lookup, no email lookup, and
// no full booking form is rendered. The choice drives:
//   * which services the picker offers (consultation only for new
//     clients; all active services for existing clients),
//   * which clinical/repeat fields are required (new clients still
//     answer the existing intake/areas question; existing clients
//     get a single optional "anything to know" note),
//   * which value is posted to the server action as client_type so
//     the matching guard rails run there too.
// The server is the source of truth for both rules; this state only
// shapes the surface the visitor sees.
type ClientType = "new" | "existing" | null;

type Slot = { start: string; end: string; startLabel: string };

type Props = {
  slug: string;
  studioName: string;
  studioAddress: string | null;
  services: Service[];
  /** HON-48. Who may be chosen, by service id. Absent or empty means no picker. */
  practitionerChoices?: Record<string, PractitionerChoice[]>;
  defaultDate: string;
  minDate: string;
  maxDate: string;
  // P0 new-client waitlist. SERVER-DERIVED presentation flag: true only when
  // the server resolved this studio's slug against the server-only allowlist.
  // Defaults to FALSE so every pre-existing render path, and any call site that
  // does not pass it, is byte-for-byte the previous behaviour.
  /**
   * PRESENTATION STATE ONLY, and the whole closed set.
   *
   * A boolean destroyed two of the four answers: `closed` and `unknown` both
   * collapsed to "not waitlisted", which renders as ordinary booking - the
   * exact opposite of what either means. Server actions still re-read the
   * canonical authority before any mutation; nothing here is trusted to admit.
   */
  newClientAdmission?: "open" | "waitlist" | "closed" | "unknown";
  /**
   * Whether the studio has an active service AND an open availability day.
   *
   * Defaults TRUE so every pre-existing call site renders exactly as before.
   * The page now mounts this component for CLOSED / UNKNOWN / WAITLIST even
   * when readiness is false, because those surfaces live here; this flag is how
   * the EXISTING-client branch keeps the answer it always gave.
   */
  structurallyBookable?: boolean;
  /**
   * HON-47. PRESENTATION ONLY: whether the studio offers its clients the portal
   * and returning-client online booking. Defaults TRUE so every existing call
   * site renders exactly as before. The server action re-derives the policy
   * from the studio row before any booking.
   */
  clientPortalEnabled?: boolean;
};

// BOOK-01 Tranche 1. The success state carries the appointment's MANAGEMENT URL
// and the TRUE confirmation-email outcome, so the card never tells the client
// their cancel/reschedule links are in an email the provider refused, and the
// client always leaves with a usable path to the booking they just made.
type Confirmation = {
  when: string;
  dateLocal: string;
  service: Service | null;
  email: string;
  // HON-47: null when the studio offers no online self-service at all.
  manageUrl: string | null;
  emailStatus: ConfirmationEmailStatus;
  // HON-47. What the studio offers online; the copy never promises more.
  selfService: { cancellation: boolean; reschedule: boolean };
};

// Render a local YYYY-MM-DD as "Tuesday, May 26" (or, with year, "Tuesday, May 26, 2026"
// if the date is not in the current year). Pure client-side formatting; no timezone
// conversion since the input is already a studio-local date and we construct a Date
// from explicit year/month/day so the runtime's local timezone offset does not shift it.
// Merge the optional "areas wanted treated" answer with the catch-all
// "anything else" notes into the single appointments.notes column the
// server already accepts. Both prefixes are labeled so the practitioner
// can see which line came from which field in the saved note. Either
// side may be blank.
function combineAreasAndNotes(areas: string, notes: string): string {
  const trimmedAreas = areas.trim();
  const trimmedNotes = notes.trim();
  const parts: string[] = [];
  if (trimmedAreas) parts.push(`Areas: ${trimmedAreas}`);
  if (trimmedNotes) parts.push(`Notes: ${trimmedNotes}`);
  return parts.join("\n");
}

// Add one calendar day to a YYYY-MM-DD studio-local date string. Used to
// advance the next-available scan past the date the user already saw as
// empty. Stays in local-date space (no UTC conversion) so DST has no
// effect: tomorrow's local-calendar date is the same regardless of time
// of day or zone offsets.
function addOneDayLocal(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return localDate;
  }
  const date = new Date(y, m - 1, d);
  date.setDate(date.getDate() + 1);
  const yy = String(date.getFullYear()).padStart(4, "0");
  const mm = String(date.getMonth() + 1).padStart(2, "0");
  const dd = String(date.getDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function formatLocalDate(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return localDate;
  }
  const date = new Date(y, m - 1, d);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

export function PublicBookForm({
  slug,
  studioName,
  studioAddress,
  services,
  practitionerChoices,
  defaultDate,
  minDate,
  maxDate,
  newClientAdmission = "open",
  structurallyBookable = true,
  clientPortalEnabled = true,
}: Props) {
  // Pre-compute the service buckets each path needs. Done once at
  // mount and re-runs only if `services` actually changes (which
  // would only happen on a fresh server-rendered page load).
  const consultationServices = useMemo(
    () => services.filter((s) => isConsultationService(s)),
    [services],
  );
  // Existing clients see the full active service list (consultations
  // and treatments). Studios that want returning clients to skip
  // consultation altogether can manage that by curating which
  // services they mark active; the public path does not need to make
  // that choice here.
  const existingClientServices = services;

  const [clientType, setClientType] = useState<ClientType>(null);

  // P0 new-client waitlist. TRUE only for a NEW client at a studio the SERVER
  // put in waitlist mode. When the flag is off this is always false and every
  // expression below reduces to exactly the previous behaviour. Existing
  // clients are never in this branch: their booking path is untouched.
  // NEW-CLIENT ONLY, in every state. An EXISTING client's path is untouched
  // whichever mode the studio is in: none of the branches below can be reached
  // with clientType === "existing".
  const isNewClient = clientType === "new";
  const waitlistNewClient = isNewClient && newClientAdmission === "waitlist";
  const closedToNewClient = isNewClient && newClientAdmission === "closed";
  const unknownForNewClient = isNewClient && newClientAdmission === "unknown";

  // THE ONE ORDERING DECISION, taken in `lib/booking/new-client-admission.ts`
  // so the whole cross-product is testable without a renderer (this suite runs
  // on the `node` environment; there is no jsdom in the repo).
  const surface = publicBookFormSurface({
    clientType,
    newClientAdmission,
    servicesCount: services.length,
    structurallyBookable,
  });
  // Slots are fetched for a NEW client only when the studio is actually open to
  // one. Asking for times a visitor may not book is a wasted round trip and a
  // misleading UI while it resolves.
  const newClientBlocked = waitlistNewClient || closedToNewClient || unknownForNewClient;
  // The picker's option set is whichever bucket matches the current
  // clientType. Until a type is chosen we still resolve a deterministic
  // first-id so the standard "default to the first service" pattern
  // works; the form is hidden in that state so the value is harmless.
  const visibleServices =
    clientType === "new"
      ? consultationServices
      : clientType === "existing"
        ? existingClientServices
        : services;
  const groups = useMemo(
    () => groupServicesByModality(visibleServices),
    [visibleServices],
  );
  const firstServiceId = groups[0]?.services[0]?.id ?? "";
  const [serviceId, setServiceId] = useState(firstServiceId);
  // HON-48. "" is No preference. A choice that is not on the current service's
  // list (the service changed) reads as No preference rather than being sent.
  const [practitionerPick, setPractitionerPick] = useState("");
  const serviceChoices: PractitionerChoice[] = practitionerChoices?.[serviceId] ?? [];
  const chosenPractitionerId = serviceChoices.some((c) => c.id === practitionerPick)
    ? practitionerPick
    : "";
  const [date, setDate] = useState(defaultDate);
  const [slots, setSlots] = useState<Slot[]>([]);
  // SCH-002: a slot READ that failed or was refused is not an empty day. Kept
  // apart from `slots` so the panel can say "could not load" instead of "No
  // availability", and bumped by Try again to re-run the fetch effect.
  const [slotsFailed, setSlotsFailed] = useState(false);
  const [slotsRetry, setSlotsRetry] = useState(0);
  const [picked, setPicked] = useState<Slot | null>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  // Separate fields client-side; combined into the single `notes` form
  // value at submit time. `areasWanted` answers "what areas are you
  // wanting treated?", primarily for consultation context. `notes` is
  // the catch-all "anything else?" line. Both stored in
  // appointments.notes (no schema change).
  const [areasWanted, setAreasWanted] = useState("");
  const [notes, setNotes] = useState("");
  // PR #163. "How did you hear about us?" attribution. Empty string
  // means the visitor did not answer; the action layer treats it as
  // null. Allowed values come from lib/booking/referral-source.ts so
  // a new option added there appears here without a second edit.
  const [referralSource, setReferralSource] = useState("");
  // SMS consent (PR Twilio v1). Defaults to false; opt-in only. The
  // checkbox is not required; phone stays required as before. Consent
  // is only honored when the submitted phone normalizes equal to the
  // stored phone for an existing client (server-side gate in
  // publicBookAppointmentAction). New clients always accept the
  // checkbox value verbatim. The helper copy below names STOP so the
  // client knows how to opt out before they consent.
  const [smsConsent, setSmsConsent] = useState(false);
  // Optional marketing/analytics consent (PR: booking consent capture).
  // Opt-in only, defaults false, never prechecked; separate from SMS +
  // treatment + payment consents. Declining does NOT block booking.
  const [marketingConsent, setMarketingConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Confirmation | null>(null);
  const [loadingSlots, startLoading] = useTransition();
  const [submitting, startSubmitting] = useTransition();
  // HON-124 item 4. `disabled={submitting}` alone cannot stop a double press:
  // `submitting` only turns true on the NEXT render, so two clicks (or Enter
  // twice) delivered before React commits both find the button enabled and both
  // post. A ref is set synchronously inside the first submit and refuses the
  // rest until that request settles. The server is the second line: the
  // booking command takes the studio lock and the appointments exclusion
  // constraint refuses an overlapping row, so a duplicate that got past this
  // would be answered "That time is no longer available", never booked twice.
  const submitLockRef = useRef(false);
  // Set only by a "slot_taken" refusal, read once by the slot-fetch effect.
  const keepErrorOnRefetchRef = useRef(false);
  // HON-48 (Codex P2). Each "Next available" search takes a number, and any
  // change to what was asked (service, practitioner, date) moves the number on.
  // A reply whose number is no longer current is dropped, so an answer for an
  // earlier practitioner can never move the date or show "nothing available"
  // for the one now chosen.
  const nextSearchRef = useRef(0);
  // Next-available lookup state. Distinct from loadingSlots so the slot
  // panel can keep its existing "Loading slots…" message while the
  // dedicated "Next available" button shows its own pending text. When
  // the lookup resolves with date===null we surface a calm exhausted-
  // horizon message.
  const [findingNext, startFindingNext] = useTransition();
  const [nextSearched, setNextSearched] = useState(false);
  const [noneInHorizon, setNoneInHorizon] = useState(false);
  // PR A (prev/next availability nav): client-side stack of the dates the
  // visitor jumped AWAY FROM via "Next available", so they can step back to a
  // prior suggested day. Purely local state, no DB, no new server action.
  // Stepping back re-runs the normal slot fetch for that day (fresh slots +
  // normal validation, never a stale/cached slot). Reset when the service
  // changes, since availability is service-specific.
  const [dateHistory, setDateHistory] = useState<string[]>([]);

  // Keep the picker's selected serviceId pinned to the currently
  // visible bucket. When clientType flips between new and existing,
  // the visibleServices set changes; if the previously-selected id
  // is no longer in that set, fall back to the first service in the
  // new bucket (or the empty-string sentinel when the bucket is
  // empty, which the form treats as "no service available"). Side
  // effect of changing serviceId triggers the slot-fetch effect
  // below, which clears the picked slot and refreshes the list.
  useEffect(() => {
    if (clientType == null) return;
    const stillVisible = visibleServices.some((s) => s.id === serviceId);
    if (stillVisible) return;
    setServiceId(visibleServices[0]?.id ?? "");
    // visibleServices is derived from `services` + `clientType` and is
    // stable across renders that don't change either input, so this
    // effect runs only on real clientType transitions or service-list
    // refreshes.
  }, [clientType, visibleServices, serviceId]);

  // Single source of truth for the slots fetch: re-runs only when slug,
  // serviceId, date, or clientType actually change. Race-safe via a
  // cancellation flag.
  //
  // No-network-before-choice guard: while clientType === null the
  // ClientTypeChooser is rendered, but this effect still runs because
  // hooks must be called unconditionally. We short-circuit BEFORE
  // calling fetchPublicSlotsAction so the first-step page load makes
  // zero public booking API calls and any stale slot list / picked
  // slot from a previous choice is cleared at the same time. The
  // request-cancellation flag handles the unrelated race where slug,
  // serviceId, or date change while a fetch is in flight.
  useEffect(() => {
    // Whatever changed, a "Next available" reply already in flight answers the
    // old question (see nextSearchRef).
    nextSearchRef.current += 1;
    if (clientType == null || newClientBlocked || !serviceId || !date) {
      setSlots([]);
      setPicked(null);
      setError(null);
      setSlotsFailed(false);
      setNextSearched(false);
      setNoneInHorizon(false);
      return;
    }
    let cancelled = false;
    // A refetch the SUBMIT asked for (the time was taken) keeps the refusal on
    // screen: it is the message that says what to do next (HON-124 item 19).
    if (keepErrorOnRefetchRef.current) keepErrorOnRefetchRef.current = false;
    else setError(null);
    setSlotsFailed(false);
    setPicked(null);
    // Reset next-available state when the underlying query changes.
    // A previous "no availability in horizon" verdict was specific to the
    // old service/date pair; clear it so the new pair gets a fresh probe.
    setNextSearched(false);
    setNoneInHorizon(false);
    startLoading(async () => {
      const r = await fetchPublicSlotsAction({
        slug,
        serviceId,
        date,
        practitionerId: chosenPractitionerId || null,
      });
      if (cancelled) return;
      if (!r.ok) {
        setError(r.error);
        setSlots([]);
        setSlotsFailed(true);
        return;
      }
      setSlots(r.slots);
    });
    return () => {
      cancelled = true;
    };
  }, [slug, serviceId, date, clientType, newClientBlocked, slotsRetry, chosenPractitionerId]);

  // Availability is service-specific, so a prior service's "next available"
  // history is meaningless after a service switch: reset it. (Runs on mount
  // too, which is a no-op since it starts empty.) Not tied to `date`, so a
  // normal next/previous jump never wipes the stack.
  useEffect(() => {
    setDateHistory([]);
  }, [serviceId]);

  function onService(v: string) {
    setServiceId(v);
  }
  function onDate(v: string) {
    setDate(v);
  }

  // Server-side "Next available" jump. One server round-trip walks
  // forward from today/selected-date through the booking horizon and
  // returns the first date with bookable future slots. The slot-fetch
  // useEffect above re-runs automatically when `date` changes.
  //
  // Two render surfaces share this handler (PR #131):
  //   1. The empty-slot path ("Next available" button). Shown when
  //      the currently displayed date has zero slots; the original
  //      behaviour.
  //   2. The populated-slot path ("Next available day" button).
  //      Shown when slots ARE available but the visitor wants to
  //      jump forward to the next bookable day after the currently
  //      displayed one.
  // Both surfaces start the lookup from addOneDayLocal(date), so
  // "next available day" always advances from whatever date is on
  // screen right now (including a manually picked date or the
  // result of a previous Next-day click). The server clamps to
  // today and to studio.public_booking_horizon_months; the same
  // MAX_NEXT_AVAILABLE_SCAN_DAYS=200 belt-and-braces cap applies.
  function onFindNext() {
    // Same no-network-before-choice guard as the slot-fetch effect:
    // until the visitor picks a client type, neither button is
    // rendered, but a stale event handler or test harness could
    // still invoke this. Bail before the action call so the public
    // surface stays silent.
    if (clientType == null) return;
    if (!serviceId) return;
    setError(null);
    setNextSearched(false);
    setNoneInHorizon(false);
    // Start the lookup from the day AFTER the currently-selected
    // date. Regardless of which surface invoked us, we advance from
    // the date in state, so clicking the populated-path button
    // multiple times keeps walking forward, and manually picking a
    // calendar date and then clicking starts the next search from
    // that manual date.
    const startFrom = addOneDayLocal(date);
    const search = ++nextSearchRef.current;
    startFindingNext(async () => {
      const r = await fetchNextAvailableDateAction({
        slug,
        serviceId,
        fromDate: startFrom,
        // HON-48: search the chosen practitioner's times, as the slot list does.
        practitionerId: chosenPractitionerId || null,
      });
      if (search !== nextSearchRef.current) return;
      setNextSearched(true);
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (r.date == null) {
        setNoneInHorizon(true);
        return;
      }
      // Remember the day we're leaving so "Back to previous result" can return
      // to it. `date` here is the currently-displayed day (pre-jump).
      setDateHistory((h) => pushAvailabilityHistory(h, date));
      setDate(r.date);
    });
  }

  // Step back to the previously-suggested availability. Pops the history stack
  // and re-selects that date; the slot-fetch effect above then refreshes that
  // day's slots (so a returned day is always shown with live, validated slots,
  // never a stale one). No booking happens here.
  function onPrevious() {
    const { previous, rest } = popAvailabilityHistory(dateHistory);
    if (previous == null) return;
    setError(null);
    setNextSearched(false);
    setNoneInHorizon(false);
    setDateHistory(rest);
    setDate(previous);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (clientType == null) {
      // Should be impossible from the rendered UI (the form is only
      // shown after a choice), but guard anyway so a stale state
      // never silently drops the client_type field on submit.
      setError("Please choose new or existing client first.");
      return;
    }
    if (!picked) {
      setError("Pick a time first.");
      return;
    }
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setError(null);
    const fd = new FormData();
    fd.set("slug", slug);
    fd.set("client_type", clientType);
    fd.set("service_id", serviceId);
    // HON-48. Empty is No preference; the server re-checks a named choice.
    fd.set("practitioner_id", chosenPractitionerId);
    fd.set("starts_at", picked.start);
    fd.set("name", name);
    fd.set("email", email);
    fd.set("phone", phone);
    // Existing clients answer one optional "anything to know" note;
    // new clients keep the existing two-field "areas wanted" + "notes"
    // shape because consultations need that context up front. Both
    // paths flatten into the single appointments.notes column.
    fd.set(
      "notes",
      clientType === "existing"
        ? notes.trim()
        : combineAreasAndNotes(areasWanted, notes),
    );
    fd.set("sms_consent", smsConsent ? "true" : "false");
    fd.set(MARKETING_CONSENT_FIELD, marketingConsent ? "true" : "false");
    // PR #163. Optional "How did you hear about us?" answer. Empty
    // string means the visitor did not answer; the action layer
    // normalises that to null. Allowed values are validated
    // server-side via parseReferralSource from
    // lib/booking/referral-source.ts.
    fd.set("referral_source", referralSource);
    startSubmitting(async () => {
      // Released however the request settles (a throw still reaches error.tsx,
      // SENTRY-BOOKING-ERR-01), so a refused booking can be corrected and sent.
      let r: Awaited<ReturnType<typeof publicBookAppointmentAction>>;
      try {
        r = await publicBookAppointmentAction(fd);
      } finally {
        submitLockRef.current = false;
      }
      if (!r.ok) {
        // HON-124 item 19. Every entry the client typed stays in state. When
        // the time was taken meanwhile, the stale choice is cleared and the
        // day's times are re-read, so "choose another time" can actually be
        // done from what is on screen.
        if (r.code === "slot_taken") {
          setPicked(null);
          keepErrorOnRefetchRef.current = true;
          setSlotsRetry((n) => n + 1);
        }
        setError(r.error);
        return;
      }
      // Snapshot the selected service + date + email at success time so the
      // confirmation card stays stable even if local form state is later
      // cleared on unmount or a re-render. BOOK-01 Tranche 1 adds the
      // management URL and the real email verdict to that same snapshot.
      const bookedService =
        services.find((s) => s.id === serviceId) ?? null;
      setDone({
        when: picked.startLabel,
        dateLocal: date,
        service: bookedService,
        email,
        manageUrl: r.manageUrl,
        emailStatus: r.confirmationEmailStatus,
        selfService: r.selfService,
      });
    });
  }

  const progress = publicBookingProgress(surface, done != null);

  if (done) {
    return (
      <WithProgress progress={progress}>
      <ConfirmationView
        confirmation={done}
        studioName={studioName}
        studioAddress={studioAddress}
        studioSlug={slug}
        clientPortalEnabled={clientPortalEnabled}
      />
      </WithProgress>
    );
  }

  // NO GLOBAL ZERO-SERVICES RETURN. It used to sit here, ahead of the chooser
  // and every admission branch, so a WAITLIST / CLOSED / UNKNOWN studio with no
  // active service rendered the generic setup copy and its real admission state
  // was thrown away — the page chose this component precisely to show that
  // state. Service count is a fact about the BOOKING path, so it is now asked
  // once a client type exists and only where booking is what the visitor is
  // being offered. `noServicesNotice` below keeps the wording identical for
  // every path that still deserves it.
  // The exact copy the removed global return rendered. Shared rather than
  // duplicated so the OPEN and existing-client paths cannot drift apart.
  const noServicesNotice = (
    <p className="text-sm text-[#6B6B6B]">
      This studio isn&rsquo;t accepting bookings yet. Please reach out
      directly.
    </p>
  );

  // First-step: client-side new/existing choice. Until a type is
  // picked the full booking form (service + date + slots + identity)
  // is NOT rendered, which means no slot fetch and no email lookup
  // are triggered. Picking a button does not call the server. The
  // identity-leak surface stays minimal: until submit, we never
  // disclose whether an email exists.
  if (surface === "chooser") {
    return (
      <WithProgress progress={progress}>
      <ClientTypeChooser
        studioName={studioName}
        onChoose={setClientType}
      />
      </WithProgress>
    );
  }

  // Existing-client path now routes to the secure client portal
  // rather than rendering the full public booking form. The pilot
  // wants returning clients to manage and (eventually) book through
  // the portal so they do not re-type name / phone / SMS consent on
  // every visit. The server action's existing-client guard from
  // PR #120 stays in place as defence in depth (the action will
  // refuse client_type=existing without an active match), but no
  // UI path here submits to it; the existing-client branch of the
  // form is intentionally unreachable from the rendered surface.
  // Full removal of the unreachable existing-client form fields is
  // deferred to a follow-up cleanup PR.
  // EXISTING CLIENT AT A STRUCTURALLY UNREADY STUDIO. Their authority is
  // untouched by the admission repair: with no active service and no open
  // availability day there is nothing for them to pick, and this is the very
  // copy they saw before the page began mounting this component for non-OPEN
  // modes. Placed BEFORE the existing-client branch below, which is the last
  // point at which `clientType` is still wider than "new".
  // EXISTING CLIENT, ZERO SERVICES. Checked before the readiness branch so this
  // path renders the SAME sentence it rendered when the global return caught it
  // first. Admission mode is deliberately absent from both conditions: it does
  // not govern existing-client authority.
  if (surface === "existing_no_services") {
    return noServicesNotice;
  }

  if (surface === "existing_unavailable") {
    return (
      <p className="text-sm text-neutral-700">
        {UNAVAILABLE_PUBLIC_BOOKING_MESSAGE}
      </p>
    );
  }

  // HON-47. The existing-client surface IS the portal sign-in. With client
  // portal access off it says how returning clients book instead.
  if (surface === "existing_portal" && !clientPortalEnabled) {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
            Booking as an{" "}
            <strong className="font-medium text-[#0A0A0A]">
              existing client
            </strong>
            .
          </p>
          <button
            type="button"
            onClick={() => setClientType(null)}
            className="text-[13px] underline"
            style={{ color: "#6B6B6B" }}
          >
            Change
          </button>
        </div>
        <p
          className="text-[15px] leading-relaxed text-[#0A0A0A]"
          data-testid="returning-client-booking-disabled"
        >
          {clientOnlineBookingDisabledMessage(studioName)}
        </p>
      </div>
    );
  }

  if (surface === "existing_portal") {
    return (
      <div className="flex flex-col gap-6">
        <div className="flex items-baseline justify-between gap-3">
          <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
            Booking as an{" "}
            <strong className="font-medium text-[#0A0A0A]">
              existing client
            </strong>
            .
          </p>
          <button
            type="button"
            onClick={() => setClientType(null)}
            className="text-[13px] underline"
            style={{ color: "#6B6B6B" }}
          >
            Change
          </button>
        </div>
        <div
          className="flex flex-col gap-4 p-6"
          style={{
            backgroundColor: "#FAFAF7",
            border: "1px solid #E5E2D9",
          }}
        >
          <h2
            className="font-[var(--font-fraunces)] text-[22px] font-bold leading-tight md:text-[26px]"
            style={{ letterSpacing: "-0.02em" }}
          >
            Already a {studioName} client?
          </h2>
          <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
            Sign in to your secure client portal to manage your upcoming
            appointments.
          </p>
          <a
            href={`/portal/login?studio=${encodeURIComponent(slug)}`}
            className="self-start px-6 py-3 text-[13px] font-medium uppercase"
            style={{
              backgroundColor: "#0A0A0A",
              color: "#FAFAF7",
              letterSpacing: "0.1em",
            }}
          >
            Sign in to client portal
          </a>
          <p className="text-[12px]" style={{ color: "#6B6B6B" }}>
            Use the email {studioName} has on file.
          </p>
        </div>
      </div>
    );
  }

  // CLOSED. No service picker, no date, no slot list, and no waitlist form:
  // this studio is not taking new clients and there is nothing to join. The
  // wording says what is true without implying it is temporary or that anything
  // went wrong, and the existing-client route stays offered beside it.
  if (surface === "closed_notice") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-neutral-700">
          {studioName} is not accepting new clients right now.
        </p>
        <button
          type="button"
          onClick={() => setClientType("existing")}
          className="self-start text-sm underline"
        >
          I&rsquo;m already a client
        </button>
      </div>
    );
  }

  // UNKNOWN. The studio's setting could not be read, so the honest answer is
  // "we cannot tell right now" - never a booking form, which would present
  // admission as available on no evidence, and never the waitlist form, which
  // would collect a stranger's details for a queue that may not exist. No
  // internal detail is shown.
  if (surface === "unknown_notice") {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-sm text-neutral-700">
          We can&rsquo;t check {studioName}&rsquo;s availability for new clients
          just now. Please try again shortly.
        </p>
        <button
          type="button"
          onClick={() => setClientType("existing")}
          className="self-start text-sm underline"
        >
          I&rsquo;m already a client
        </button>
      </div>
    );
  }

  // P0 new-client waitlist. As soon as the visitor says "new client" at a
  // waitlisted studio they get the waitlist form — no service picker, no date,
  // no slot list, and no slot fetch (the effect above short-circuits). They are
  // never walked through a booking flow only to be refused at the end. Placed
  // BEFORE the no-consultation-service branch: a waitlisted studio's service
  // catalogue is irrelevant because nothing here books anything.
  if (surface === "waitlist_journey") {
    return (
      <NewClientWaitlistForm
        slug={slug}
        studioName={studioName}
        onContinueAsExistingClient={() => setClientType("existing")}
      />
    );
  }

  // New-client + no consultation service published: surface a calm
  // generic message and let the visitor switch back to existing. We
  // do NOT fall through to showing every active service; the spec
  // is explicit that new clients must not see non-consultation
  // services. The studio name is interpolated only as the page
  // anchor; the message itself does not expose service catalogue
  // state beyond "consultation is not set up".
  // NEW CLIENT, OPEN, ZERO SERVICES. Reached only when the studio is OPEN: the
  // CLOSED, UNKNOWN and WAITLIST branches above have already returned their own
  // surfaces. OPEN's surface IS the booking form, so with nothing to book the
  // structural answer is the right one and the wording is unchanged.
  if (surface === "no_services_notice") {
    return noServicesNotice;
  }

  if (clientType === "new" && consultationServices.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        <p className="text-[15px] leading-[1.6]">
          Online consultation booking is not set up yet. Please contact{" "}
          {studioName}.
        </p>
        <button
          type="button"
          onClick={() => setClientType(null)}
          className="self-start text-[13px] underline"
          style={{ color: "#6B6B6B" }}
        >
          Change
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-8">
      {progress && <BookingProgress progress={progress} />}
      {/* Small client-type bar so the visitor can see (and undo)
          their choice. Plain underlined Change link rather than a
          full segmented control so it does not compete with the
          form. */}
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
          Booking as a{" "}
          <strong className="font-medium text-[#0A0A0A]">
            {clientType === "new" ? "new client" : "existing client"}
          </strong>
          .
        </p>
        <button
          type="button"
          onClick={() => setClientType(null)}
          className="text-[13px] underline"
          style={{ color: "#6B6B6B" }}
        >
          Change
        </button>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Service" required>
          <select
            value={serviceId}
            onChange={(e) => onService(e.target.value)}
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          >
            {groups.map((group) =>
              groups.length === 1 && group.modality === null ? (
                // Single ungrouped bucket: skip the optgroup wrapper so the
                // dropdown reads as a flat list without an "Other" heading.
                group.services.map((s) => (
                  <option key={s.id} value={s.id}>
                    {formatServiceLabel(s)}
                  </option>
                ))
              ) : (
                <optgroup key={group.modality ?? "_other"} label={group.label}>
                  {group.services.map((s) => (
                    <option key={s.id} value={s.id}>
                      {formatServiceLabel(s)}
                    </option>
                  ))}
                </optgroup>
              ),
            )}
          </select>
        </Field>
        {serviceChoices.length > 0 && (
          <Field label="Practitioner">
            <select
              data-testid="practitioner-picker"
              value={chosenPractitionerId}
              onChange={(e) => setPractitionerPick(e.target.value)}
              className="w-full bg-transparent py-2 text-[16px] outline-hidden focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2"
              style={{ borderBottom: "1px solid #0A0A0A" }}
            >
              <option value="">No preference</option>
              {serviceChoices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <Field label="Date" required>
          <input
            type="date"
            value={date}
            min={minDate}
            max={maxDate}
            onChange={(e) => onDate(e.target.value)}
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          />
        </Field>
      </div>

      <div className="flex flex-col gap-3">
        <span
          className="text-[12px] font-medium uppercase"
          style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
        >
          {`Available times for ${formatLocalDate(date)}`}
        </span>
        {loadingSlots ? (
          <p className="text-sm text-[#6B6B6B]">Loading slots…</p>
        ) : slotsFailed ? (
          <div className="flex flex-col gap-3" role="alert" data-testid="slots-load-failed">
            <p className="text-sm text-[#6B6B6B]">
              {`Times for ${formatLocalDate(date)} could not be loaded. This is not the same as no availability.`}
            </p>
            <button
              type="button"
              onClick={() => setSlotsRetry((n) => n + 1)}
              className="self-start px-3 py-1.5 text-xs font-medium uppercase"
              style={{
                border: "1px solid #0A0A0A",
                backgroundColor: "transparent",
                color: "#0A0A0A",
                letterSpacing: "0.1em",
              }}
            >
              Try again
            </button>
          </div>
        ) : slots.length === 0 ? (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-[#6B6B6B]">
              {`No availability on ${formatLocalDate(date)}.`}
            </p>
            {noneInHorizon ? (
              <p className="text-sm text-[#6B6B6B]">
                No availability within the current booking window. Please
                check back later or contact the studio.
              </p>
            ) : (
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={onFindNext}
                  disabled={findingNext}
                  className="px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                  style={{
                    border: "1px solid #0A0A0A",
                    backgroundColor: "transparent",
                    color: "#0A0A0A",
                    letterSpacing: "0.1em",
                  }}
                >
                  {findingNext ? "Finding…" : "Next available"}
                </button>
                {nextSearched && (
                  <span className="text-xs text-[#6B6B6B]">
                    Tap a time to confirm.
                  </span>
                )}
              </div>
            )}
            {dateHistory.length > 0 && (
              <button
                type="button"
                onClick={onPrevious}
                disabled={findingNext}
                className="self-start px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                style={{
                  border: "1px solid #0A0A0A",
                  backgroundColor: "transparent",
                  color: "#0A0A0A",
                  letterSpacing: "0.1em",
                }}
              >
                Back to previous result
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-2">
              {slots.map((s) => {
                const sel = picked?.start === s.start;
                return (
                  <button
                    key={s.start}
                    type="button"
                    onClick={() => setPicked(s)}
                    className={`px-4 py-2 text-sm transition ${
                      sel
                        ? "bg-[#0A0A0A] text-[#FAFAF7]"
                        : "bg-white text-[#0A0A0A] hover:bg-[#F5F2EB]"
                    }`}
                    style={{ border: "1px solid #0A0A0A" }}
                  >
                    {s.startLabel}
                  </button>
                );
              })}
            </div>

            {/* PR #131. "Next available day" jump from a date that
                already HAS slots. The pilot friction Chloe surfaced
                was that once any slot appeared, the existing "Next
                available" button disappeared, so a client whose
                preferred times don't fit had to click calendar dates
                one by one. We reuse the same onFindNext handler
                (which already starts from addOneDayLocal(date) and
                hits the same fetchNextAvailableDateAction with the
                same studio.public_booking_horizon_months horizon and
                MAX_NEXT_AVAILABLE_SCAN_DAYS=200 server-side cap), so
                the search semantics are identical to the existing
                button. The only difference is the surface: this one
                renders when slots.length > 0. The boundary message
                below is the spec's "No later availability is
                currently published. Please contact the studio." line
                shown when the server returns date: null. */}
            {noneInHorizon ? (
              <p className="text-sm text-[#6B6B6B]">
                No later availability is currently published. Please
                contact the studio.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <p className="text-xs" style={{ color: "#6B6B6B" }}>
                  Do these times not work? Check the next available day.
                </p>
                <button
                  type="button"
                  onClick={onFindNext}
                  disabled={findingNext}
                  className="self-start px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                  style={{
                    border: "1px solid #0A0A0A",
                    backgroundColor: "transparent",
                    color: "#0A0A0A",
                    letterSpacing: "0.1em",
                  }}
                >
                  {findingNext ? "Finding next day..." : "Next available day"}
                </button>
              </div>
            )}
            {dateHistory.length > 0 && (
              <button
                type="button"
                onClick={onPrevious}
                disabled={findingNext}
                className="self-start px-3 py-1.5 text-xs font-medium uppercase disabled:opacity-50"
                style={{
                  border: "1px solid #0A0A0A",
                  backgroundColor: "transparent",
                  color: "#0A0A0A",
                  letterSpacing: "0.1em",
                }}
              >
                Back to previous result
              </button>
            )}
          </div>
        )}
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Your name" required>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          />
        </Field>
        <Field label="Email" required>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
            className="w-full bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          />
        </Field>
      </div>

      <Field label="Phone" required>
        <input
          type="tel"
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          required
          className="w-full bg-transparent py-2 text-[16px] outline-none"
          style={{ borderBottom: "1px solid #0A0A0A" }}
        />
      </Field>

      {/* SMS consent. Opt-in only; not required. The server-side
          consent rule only stamps sms_consent_at when this is true
          AND (new client OR submitted phone normalizes to the stored
          phone for an existing client). Helper line names STOP so the
          client knows the exit before they consent. */}
      <AppointmentSmsConsent
        studioName={studioName}
        checked={smsConsent}
        onChange={setSmsConsent}
      />

      {/* Optional marketing/analytics consent. Opt-in only; never
          prechecked; separate from SMS + treatment + payment consents.
          Declining does NOT block booking. Value is captured into
          booking_tracking_consents (migration 0106); no provider is wired
          and no data is sent from this form. Compacted UI: a short visible
          label so this optional item does not overshadow the booking task,
          with the full privacy explanation moved into a collapsed <details>
          (the checkbox, its default-unchecked state, and the submitted value
          are unchanged). */}
      <div className="text-[14px] leading-[1.5]">
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            checked={marketingConsent}
            onChange={(e) => setMarketingConsent(e.target.checked)}
            className="mt-1 h-4 w-4 flex-none"
          />
          <span>Optional: help this studio measure ad performance.</span>
        </label>
        <details className="ml-7 mt-1 text-[12px]" style={{ color: "#6B6B6B" }}>
          <summary className="cursor-pointer">What does this mean?</summary>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-4">
            <li>
              The studio may use privacy-safe marketing and analytics tools.
            </li>
            <li>Hone does not send clinical or treatment details.</li>
            <li>You can book even if you leave this unchecked.</li>
          </ul>
        </details>
      </div>

      {/* Areas-wanted question is for new clients only. Existing
          clients have already discussed treatment areas during their
          consultation and intake, so a returning visitor sees just
          one optional "anything to know" line. The submit handler
          flattens both into the single appointments.notes column. */}
      {clientType === "new" && (
        <Field
          label="What areas are you wanting treated?"
          helperText="For example: upper lip, chin, underarms, bikini line."
        >
          <textarea
            rows={2}
            value={areasWanted}
            onChange={(e) => setAreasWanted(e.target.value)}
            className="w-full resize-none bg-transparent py-2 text-[16px] outline-none"
            style={{ borderBottom: "1px solid #0A0A0A" }}
          />
        </Field>
      )}

      {/* Existing-client path early-returns above with the portal
          sign-in card, so only the new-client branch reaches this
          field; the previous existing-client label is no longer
          reachable from the UI. */}
      <Field label="Anything else?">
        <textarea
          rows={3}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          className="w-full resize-none bg-transparent py-2 text-[16px] outline-none"
          style={{ borderBottom: "1px solid #0A0A0A" }}
        />
      </Field>

      {/* PR #163. Booking attribution. Optional dropdown that captures
          "How did you hear about us?" at booking time. Helper text
          stays low-key so it does not feel like a required question.
          Allowed values + display labels live in
          lib/booking/referral-source.ts so this list, the action's
          validation, and the practitioner-facing display all read
          from one place. */}
      <Field
        label="How did you hear about us?"
        helperText="Optional. Helps the studio understand where new clients come from."
      >
        <select
          name="referral_source"
          value={referralSource}
          onChange={(e) => setReferralSource(e.target.value)}
          className="w-full bg-transparent py-2 text-[16px] outline-none"
          style={{ borderBottom: "1px solid #0A0A0A" }}
        >
          <option value="">Select an option (optional)</option>
          {REFERRAL_SOURCE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
      </Field>

      <div className="flex items-center gap-4">
        <button
          type="submit"
          disabled={submitting}
          className="px-8 py-4 text-[14px] font-medium uppercase disabled:opacity-50"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
            letterSpacing: "0.1em",
          }}
        >
          {submitting ? "Booking…" : "Book appointment"}
        </button>
        {/* MOUNTED AT ALL TIMES; only the text changes, so the refusal is
            announced (a live region inserted already holding its message is
            not reliably read). HON-124 item 19. */}
        <span role="alert" data-testid="booking-error" className="text-[13px] text-red-600">
          {error ?? ""}
        </span>
      </div>
    </form>
  );
}

// HON-124 item 8. "Step n of 3" above the current step. Plain text, so it is
// read as part of the page rather than announced on every change; the label is
// the step's own name. Same eyebrow type the form's section captions use.
function BookingProgress({ progress }: { progress: PublicBookingProgress }) {
  return (
    <p
      data-testid="booking-progress"
      className="text-[12px] font-medium uppercase"
      style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
    >
      {`Step ${progress.step} of ${progress.total}: ${progress.label}`}
    </p>
  );
}

function WithProgress({
  progress,
  children,
}: {
  progress: PublicBookingProgress | null;
  children: React.ReactNode;
}) {
  if (!progress) return <>{children}</>;
  return (
    <div className="flex flex-col gap-6">
      <BookingProgress progress={progress} />
      {children}
    </div>
  );
}

// First-step new/existing choice. Renders a heading, a short
// explanation, and two buttons. No network call on click, no email
// lookup, no slot fetch: the parent simply flips clientType and
// re-renders into the full booking form. Studio name is the only
// dynamic piece in the copy.
function ClientTypeChooser({
  studioName,
  onChoose,
}: {
  studioName: string;
  onChoose: (type: "new" | "existing") => void;
}) {
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-4">
        <h2
          className="font-[var(--font-fraunces)] text-[28px] font-bold leading-tight md:text-[34px]"
          style={{ letterSpacing: "-0.02em" }}
        >
          Are you new to {studioName}?
        </h2>
        <p className="text-[15px] leading-[1.6]" style={{ color: "#3F3F3F" }}>
          New clients start with a consultation so {studioName} can review
          your goals, health history, and treatment plan before booking
          treatment time.
        </p>
      </div>
      {/* PR #138 Part 1. Move backgroundColor + border off the
          inline style attribute so the hover variants below
          actually win. Inline style has higher CSS specificity than
          Tailwind utilities; the prior version kept bg pinned to
          beige via inline style while the hover utility tried to
          flip it to dark, so on hover the bg stayed beige AND the
          text flipped to beige -> invisible text. Moving every
          state-dependent style into Tailwind classes lets the
          default + hover + focus-visible states all paint
          correctly. focus-visible:ring keeps keyboard navigation
          readable. */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-stretch">
        <button
          type="button"
          onClick={() => onChoose("new")}
          className="flex flex-col items-start gap-1 border border-[#0A0A0A] bg-[#FAFAF7] px-6 py-4 text-left text-[#0A0A0A] transition hover:bg-[#0A0A0A] hover:text-[#FAFAF7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2"
        >
          <span className="text-[15px] font-medium uppercase tracking-[0.1em]">
            I&rsquo;m a new client
          </span>
          <span className="text-[12px] opacity-80">
            Start with a consultation.
          </span>
        </button>
        <button
          type="button"
          onClick={() => onChoose("existing")}
          className="flex flex-col items-start gap-1 border border-[#0A0A0A] bg-[#FAFAF7] px-6 py-4 text-left text-[#0A0A0A] transition hover:bg-[#0A0A0A] hover:text-[#FAFAF7] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0A0A0A] focus-visible:ring-offset-2"
        >
          <span className="text-[15px] font-medium uppercase tracking-[0.1em]">
            I&rsquo;m an existing client
          </span>
          <span className="text-[12px] opacity-80">
            For returning {studioName} clients. Use the email {studioName}{" "}
            has on file.
          </span>
        </button>
      </div>
    </div>
  );
}

function Field({
  label,
  required,
  helperText,
  children,
}: {
  label: string;
  required?: boolean;
  helperText?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-2">
      <span
        className="text-[12px] font-medium uppercase"
        style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
      >
        {label}
        {required && (
          <span
            aria-hidden
            className="ml-1 text-red-600 normal-case"
            style={{ letterSpacing: "0" }}
          >
            *
          </span>
        )}
      </span>
      {children}
      {helperText && (
        <span className="text-xs text-[#6B6B6B]">{helperText}</span>
      )}
    </label>
  );
}

// Bold the client's own address wherever a step names it, so a mistyped email
// is easy to spot: the emphasis the pre-Tranche-1 card carried on that line.
// Purely derived from data already on screen: it reads the address, never the
// email STATUS, so no status decision returns to the JSX. A step that does not
// mention the address renders unchanged.
function emphasiseEmail(step: string, email: string): React.ReactNode {
  if (!email || !step.includes(email)) return step;
  const [before, ...rest] = step.split(email);
  return (
    <>
      {before}
      <strong>{email}</strong>
      {rest.join(email)}
    </>
  );
}

// Public booking confirmation surface. Pure display, no actions, no
// fetches, no side effects. The booking has already been created and
// the confirmation email already dispatched by the server action by
// the time this renders.
function ConfirmationView({
  confirmation,
  studioName,
  studioAddress,
  studioSlug,
  clientPortalEnabled,
}: {
  confirmation: Confirmation;
  studioName: string;
  studioAddress: string | null;
  studioSlug: string;
  clientPortalEnabled: boolean;
}) {
  const formattedDate = formatLocalDate(confirmation.dateLocal);
  const serviceName = confirmation.service?.name ?? null;
  const durationMinutes =
    confirmation.service?.default_duration_minutes ?? null;
  // BOOK-01 Tranche 1. Copy is decided by the ACTUAL provider outcome, in a
  // pure function the unit lane can execute (this file is `.tsx` and the unit
  // lane is node-only, so a rule left inside JSX would only ever be provable
  // by a source regex).
  const copy = buildBookingConfirmationCopy({
    emailStatus: confirmation.emailStatus,
    email: confirmation.email,
    selfService: {
      ...confirmation.selfService,
      manageLink: confirmation.manageUrl !== null,
    },
  });
  return (
    <div className="flex flex-col gap-8">
      <div>
        <span
          className="text-[12px] font-medium uppercase"
          style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
        >
          Confirmed
        </span>
        <h2
          className="font-[var(--font-fraunces)] mt-3 text-[32px] font-bold leading-tight md:text-[40px]"
          style={{ letterSpacing: "-0.025em" }}
        >
          Your appointment is booked
        </h2>
      </div>

      {/* Appointment summary card. Service + date + time + studio, in
          that scan order. */}
      <dl
        className="flex flex-col gap-3 p-6"
        style={{
          backgroundColor: "#FAFAF7",
          border: "1px solid #E5E2D9",
        }}
      >
        {serviceName && (
          <ConfirmationRow label="Service">
            {serviceName}
            {durationMinutes != null && (
              <span style={{ color: "#6B6B6B" }}> · {durationMinutes} min</span>
            )}
          </ConfirmationRow>
        )}
        <ConfirmationRow label="When">
          <span className="font-medium">{formattedDate}</span>
          <span style={{ color: "#6B6B6B" }}> · {confirmation.when}</span>
        </ConfirmationRow>
        <ConfirmationRow label="Where">
          <span className="font-medium">{studioName}</span>
          {studioAddress && (
            <>
              <br />
              <span style={{ color: "#6B6B6B" }}>{studioAddress}</span>
            </>
          )}
        </ConfirmationRow>
      </dl>

      {/* What happens next. The lines come from the pure copy builder, which
          never asserts a delivery the provider did not make. */}
      <div className="flex flex-col gap-3">
        <h3
          className="text-[12px] font-medium uppercase"
          style={{ letterSpacing: "0.2em", color: "#6B6B6B" }}
        >
          What happens next
        </h3>
        <ul className="flex flex-col gap-2 text-[16px] leading-relaxed text-[#0A0A0A]">
          {copy.steps.map((step) => (
            <li key={step}>{emphasiseEmail(step, confirmation.email)}</li>
          ))}
        </ul>
      </div>

      {/* PRIMARY exit, present in ALL THREE email states. This link is the
          client's guaranteed path to the booking and depends on no provider:
          it carries the raw token this request minted, of which only the
          SHA-256 was ever stored. /manage surfaces reschedule and cancel
          behind the studio's policies, so one link covers every action. */}
      {confirmation.manageUrl ? (
      <div className="flex flex-col gap-3">
        <a
          href={confirmation.manageUrl}
          className="self-start px-6 py-3 text-[13px] font-medium uppercase"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
            letterSpacing: "0.1em",
          }}
        >
          {copy.manageLabel}
        </a>
        {copy.urgesSavingLink && (
          // Deliberately says SAVE THE LINK, not "bookmark this page": this
          // card is client-side state and a refresh returns to the empty
          // booking form. Only the link survives.
          <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
            Save that link: it&rsquo;s how you manage this appointment.
          </p>
        )}
      </div>
      ) : (
        // HON-47. The studio offers no online self-service, so the card says
        // how a change is made instead of offering a link that would refuse.
        <p className="text-[15px] leading-relaxed text-[#0A0A0A]">
          To change or cancel this appointment, please contact {studioName}{" "}
          directly.
        </p>
      )}

      {/* SECONDARY, durable fallback. Existing route, unchanged: the portal
          login page reads ?studio=<slug> to scope the sign-in to THIS studio
          (app/portal/login/page.tsx), and the portal itself mints a fresh
          management token per upcoming appointment. Deliberately quiet and
          deliberately not required: the in-band link above is primary, and
          nothing here asks the client to sign in to manage this booking. */}
      {clientPortalEnabled && (
      <div className="flex flex-col gap-2">
        <a
          href={`/portal/login?studio=${encodeURIComponent(studioSlug)}`}
          className="self-start text-[13px] underline"
          style={{ color: "#6B6B6B" }}
        >
          Or sign in to your {studioName} client portal
        </a>
        <p className="text-[12px]" style={{ color: "#6B6B6B" }}>
          Use the email you booked with. Your upcoming appointments are always
          there.
        </p>
      </div>
      )}

      {/* Subtle payment reassurance. Phase 1 booking does not collect
          cards; making this explicit prevents the "did I miss a step?"
          worry. Kept small + muted. */}
      <p className="text-[13px]" style={{ color: "#6B6B6B" }}>
        No payment was collected for this booking.
      </p>
    </div>
  );
}

function ConfirmationRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:gap-4">
      <dt
        className="flex-none text-[11px] font-medium uppercase sm:w-20"
        style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
      >
        {label}
      </dt>
      <dd className="text-[15px] text-[#0A0A0A]">{children}</dd>
    </div>
  );
}
