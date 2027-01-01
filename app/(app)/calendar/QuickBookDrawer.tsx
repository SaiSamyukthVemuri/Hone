"use client";

import { useDashboardRebook } from "./dashboard-rebook-context";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  formatServiceLabel,
  groupServicesByModality,
  type ServiceMenuItem,
} from "@/lib/booking/format";
import { formatClockLabel, type TimeFormat } from "@/lib/booking/tz";
import { appointmentStartFromLocal } from "@/lib/booking/local-time-policy";
import { LocalTimeProblem } from "@/components/booking/LocalTimeProblem";
import { createDrawerRoster, rankDrawerClients } from "@/lib/clients/drawer-matches";
import { clientDisplayName } from "@/lib/clients/identity";
import {
  fetchSlotsForClientBookingAction,
  fetchEligiblePractitionersAction,
  type EligiblePractitioner,
} from "../clients/[id]/booking-actions";
import {
  bookAppointmentForClientAction,
  createClientForCalendarBookingAction,
  fetchLastServiceForClientAction,
} from "./actions";
import { buttonClasses } from "@/components/ui/button";
import { SameDayWarningDialog } from "@/components/booking/SameDayWarningDialog";
import { SAME_DAY_ACK_FIELD, type SameDayWarning } from "@/lib/booking/same-day-shared";
import { CONTROL_COMPACT_FINE_POINTER, CONTROL_MIN_TOUCH, FOCUS_RING, NAV_ROW_FEEDBACK, NAV_ROW_FOCUS, PRESS_TRANSITION, TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";

const FIELD_FLOOR_AND_RING = cx("min-h-11 pointer-fine:min-h-0", FOCUS_RING);
const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

type LastService = {
  serviceId: string;
  serviceName: string;
  durationMinutes: number;
  lastLocalDate: string;
};

export type QuickBookDraft = {
  localDate: string;
  localTime: string;
  durationMinutes?: number;
  opening?: { start: string; end: string; serviceId: string; clientId?: string };
};

export type QuickBookClient = {
  id: string;
  name: string;
  preferred_name?: string | null;
  email: string | null;
  phone: string | null;
  pronouns: string | null;
};

type Slot = { start: string; end: string; startLabel: string };

type Props = {
  open: boolean;
  draft: QuickBookDraft | null;
  clients: QuickBookClient[];
  services: ServiceMenuItem[];
  studioTimezone: string;
  timeFormat: TimeFormat;
  practitionerCapacityEnabled: boolean;
  isOwner: boolean;
  currentPractitionerId: string;
  currentPractitionerName: string;
  preferredPractitionerId?: string;
  onClose: () => void;
  onBooked?: () => void;
};

const MAX_CLIENT_RESULTS = 12;

function formatLocalDate(localDate: string): string {
  const [y, m, d] = localDate.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return localDate;
  }
  const dt = new Date(y, m - 1, d);
  const sameYear = dt.getFullYear() === new Date().getFullYear();
  return dt.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  });
}

export function QuickBookDrawer({
  open,
  draft,
  clients,
  services,
  studioTimezone,
  timeFormat,
  practitionerCapacityEnabled,
  isOwner,
  currentPractitionerId,
  currentPractitionerName,
  preferredPractitionerId: columnPractitionerId,
  onBooked,
  onClose,
}: Props) {
  const router = useRouter();
  const rebook = useDashboardRebook();
  const rebookClient = useMemo(() => {
    if (!rebook) return null;
    const contact = clients.find(client => client.id === rebook.clientId);
    return {
      id: rebook.clientId, name: rebook.clientName,
      email: contact?.email ?? null, phone: contact?.phone ?? null, pronouns: contact?.pronouns ?? null,
    };
  }, [clients, rebook]);
  const serviceGroups = useMemo(
    () => groupServicesByModality(services),
    [services],
  );
  const firstServiceId = rebook
    ? services.find(service => service.id === rebook.serviceId)?.id ?? ""
    : serviceGroups[0]?.services[0]?.id ?? "";

  const showSelector = isOwner;
  const [eligible, setEligible] = useState<EligiblePractitioner[]>([]);
  const [eligibleError, setEligibleError] = useState<string | null>(null);
  const preferredPractitionerId = columnPractitionerId ?? rebook?.practitionerId;
  const initialTarget = (showSelector && preferredPractitionerId) || currentPractitionerId;
  const [target, setTarget] = useState<string>(initialTarget);
  const [loadingPractitioners, startLoadingPractitioners] = useTransition();
  const eligibleReq = useRef(0);
  function resolveDefaultTarget(list: EligiblePractitioner[], current: string): string {
    if (list.some((p) => p.id === current)) return current;
    if (list.some((p) => p.id === currentPractitionerId)) return currentPractitionerId;
    return list[0]?.id ?? "";
  }

  const [clientMode, setClientMode] = useState<"search" | "new">("search");
  const [clientQuery, setClientQuery] = useState("");
  const [selectedClient, setSelectedClient] =
    useState<QuickBookClient | null>(() => rebookClient ?? clients.find((c) => c.id === draft?.opening?.clientId) ?? null);
  const [extraClients, setExtraClients] = useState<QuickBookClient[]>([]);
  const [newClientName, setNewClientName] = useState("");
  const [newClientEmail, setNewClientEmail] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  const [newClientPronouns, setNewClientPronouns] = useState("");
  const [newClientError, setNewClientError] = useState<string | null>(null);
  const [creatingClient, startCreatingClient] = useTransition();
  const [serviceId, setServiceId] = useState(draft?.opening?.serviceId ?? firstServiceId);
  const [lastService, setLastService] = useState<LastService | null>(null);
  const [loadingLastService, startLoadingLastService] = useTransition();
  const [slots, setSlots] = useState<Slot[]>([]);
  const [pickedSlot, setPickedSlot] = useState<Slot | null>(null);
  const [notes, setNotes] = useState("");
  const [overrideEnabled, setOverrideEnabled] = useState(false);
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);
  const [overrideLocalTime, setOverrideLocalTime] = useState<string>("");
  const [overrideOccurrence, setOverrideOccurrence] = useState<string | null>(null);
  const [overrideDurationMinutes, setOverrideDurationMinutes] =
    useState<string>("");
  const autoOverrideRef = useRef(false);
  function markOverrideExplicit() {
    autoOverrideRef.current = false;
  }
  const [error, setError] = useState<string | null>(null);
  const [loadingSlots, startLoadingSlots] = useTransition();
  const [booking, startBooking] = useTransition();
  const [sameDay, setSameDay] = useState<SameDayWarning | null>(null);
  // Constraint: Keep both books exactly what the warning describes, not what the form says by then.
  const askedRef = useRef<FormData | null>(null);

  useEffect(() => {
    if (!open) {
      setClientMode("search");
      setClientQuery("");
      setSelectedClient(rebookClient);
      setExtraClients([]);
      setNewClientName("");
      setNewClientEmail("");
      setNewClientPhone("");
      setNewClientPronouns("");
      setNewClientError(null);
      setServiceId(firstServiceId);
      setLastService(null);
      setSlots([]);
      setPickedSlot(null);
      setNotes("");
      setError(null);
      setSameDay(null);
      setEligible([]);
      setEligibleError(null);
      setTarget(initialTarget);
      setOverrideEnabled(false);
      setOverrideConfirmed(false);
      setOverrideLocalTime("");
      setOverrideOccurrence(null);
      setOverrideDurationMinutes("");
      autoOverrideRef.current = false;
    }
  }, [open, firstServiceId, initialTarget, rebookClient]);

  const selectedService = services.find(service => service.id === serviceId);
  const differentPreviousDuration = rebook && rebook.serviceId === selectedService?.id
    && rebook.durationMinutes !== selectedService?.default_duration_minutes ? rebook.durationMinutes : null;
  const rebookDuration = differentPreviousDuration !== null && differentPreviousDuration >= 15
    && differentPreviousDuration <= 360 && differentPreviousDuration % 15 === 0 ? differentPreviousDuration : null;

  useEffect(() => {
    if (open && draft?.localTime) {
      setOverrideLocalTime(draft.localTime);
      setOverrideOccurrence(null);
    }
  }, [open, draft?.localTime]);

  useEffect(() => {
    if (!open) return;
    const dragMinutes = draft?.durationMinutes;
    if (dragMinutes && dragMinutes > 0) {
      setOverrideDurationMinutes(String(dragMinutes));
      setOverrideEnabled(true);
      setOverrideConfirmed(false);
      autoOverrideRef.current = true;
    } else {
      setOverrideDurationMinutes(rebookDuration === null ? "" : String(rebookDuration));
      setOverrideEnabled(rebookDuration !== null);
      setOverrideConfirmed(false);
      autoOverrideRef.current = false;
    }
  }, [open, draft?.localDate, draft?.localTime, draft?.durationMinutes, rebookDuration]);

  useEffect(() => {
    if (!open) return;
    if (autoOverrideRef.current) {
      setOverrideDurationMinutes("");
    }
  }, [open, serviceId]);

  useEffect(() => {
    if (!open || !showSelector || !serviceId) return;
    const req = ++eligibleReq.current;
    setEligibleError(null);
    startLoadingPractitioners(async () => {
      const r = await fetchEligiblePractitionersAction(serviceId);
      if (req !== eligibleReq.current) return;
      if (!r.ok) {
        setEligibleError(r.error);
        setEligible([]);
        setTarget("");
        return;
      }
      setEligible(r.practitioners);
      setTarget((prev) => {
        if (draft?.opening && prev === preferredPractitionerId && !r.practitioners.some((p) => p.id === prev)) return "";
        return resolveDefaultTarget(r.practitioners, prev);
      });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, showSelector, serviceId]);

  useEffect(() => {
    if (!open || !selectedClient || rebook) {
      setLastService(null);
      return;
    }
    let cancelled = false;
    setLastService(null);
    const clientId = selectedClient.id;
    startLoadingLastService(async () => {
      const r = await fetchLastServiceForClientAction(clientId);
      if (cancelled) return;
      setLastService(r.ok ? r.lastService : null);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedClient?.id, rebook]);

  const panelRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const panelShown = open && Boolean(draft);
  useEffect(() => {
    if (!panelShown) return;
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const t = window.setTimeout(() => panelRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(t);
      const opener = openerRef.current;
      openerRef.current = null;
      if (opener?.isConnected) opener?.focus?.();
    };
  }, [panelShown]);

  useEffect(() => {
    if (!open || sameDay || booking) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const nodes = Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE));
        if (nodes.length === 0) return;
        const first = nodes[0];
        const last = nodes[nodes.length - 1];
        const inside = panelRef.current.contains(document.activeElement);
        if (e.shiftKey && (!inside || document.activeElement === first || document.activeElement === panelRef.current)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
          e.preventDefault();
          first.focus();
        }
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, sameDay, booking]);

  useEffect(() => {
    if (!open || !draft || !serviceId || (showSelector && !target)) {
      setSlots([]);
      setPickedSlot(null);
      return;
    }
    let cancelled = false;
    const targetDate = draft.localDate;
    const targetHint = draft.localTime;
    startLoadingSlots(async () => {
      const r = await fetchSlotsForClientBookingAction({
        serviceId,
        date: targetDate,
        practitionerId: showSelector ? target : undefined,
      });
      if (cancelled) return;
      if (!r.ok) {
        setError(r.error);
        setSlots([]);
        setPickedSlot(null);
        return;
      }
      setError(null);
      const nowMs = Date.now();
      const futureSlots = r.slots.filter(
        (s) => new Date(s.start).getTime() > nowMs,
      );
      setSlots(futureSlots);
      const opening = draft.opening;
      const sameBooking = opening && serviceId === opening.serviceId && (!showSelector || target === preferredPractitionerId);
      const exact = opening
        ? futureSlots.find((s) => sameBooking && Date.parse(s.start) === Date.parse(opening.start)
          && Date.parse(s.end) === Date.parse(opening.end))
        : futureSlots.find((s) => s.startLabel === targetHint);
      if (sameBooking && !exact) {
        setError("That opening is no longer available. Choose another time.");
      }
      if (exact && autoOverrideRef.current) {
        setOverrideEnabled(false);
        setOverrideConfirmed(false);
        setOverrideDurationMinutes("");
        autoOverrideRef.current = false;
      }
      setPickedSlot(exact ?? null);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, draft?.localDate, draft?.localTime, serviceId, showSelector, target]);

  const allClients = useMemo(
    () => createDrawerRoster([...extraClients, ...clients]),
    [extraClients, clients],
  );

  if (!open || !draft) return null;

  const formattedDate = formatLocalDate(draft.localDate);
  const formattedTime = formatClockLabel(draft.localTime, timeFormat);
  function addMinutesToLocalHHMM(hhmm: string, minutes: number): string {
    const [hStr, mStr] = hhmm.split(":");
    const h = Number(hStr);
    const m = Number(mStr);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
    const total = h * 60 + m + minutes;
    const wrapped = ((total % (24 * 60)) + 24 * 60) % (24 * 60);
    const eh = Math.floor(wrapped / 60);
    const em = wrapped % 60;
    return `${String(eh).padStart(2, "0")}:${String(em).padStart(2, "0")}`;
  }
  const dragDurationForHeader = draft.durationMinutes ?? null;
  const dragEndTimeLabel =
    dragDurationForHeader != null && dragDurationForHeader > 0
      ? formatClockLabel(
          addMinutesToLocalHHMM(draft.localTime, dragDurationForHeader),
          timeFormat,
        )
      : null;

  const ranked = selectedClient || clientMode !== "search"
    ? { matches: [] as QuickBookClient[], total: 0 }
    : rankDrawerClients(allClients, clientQuery, MAX_CLIENT_RESULTS);
  const clientMatches = ranked.matches;
  const totalMatches = ranked.total;

  const overrideChoice =
    draft
      ? appointmentStartFromLocal(draft.localDate, overrideLocalTime, studioTimezone, timeFormat, overrideOccurrence)
      : null;
  const overrideTimeValid = overrideChoice?.ok === true;
  const parsedOverrideDuration = (() => {
    if (!overrideDurationMinutes) return null;
    const n = parseInt(overrideDurationMinutes, 10);
    if (!Number.isFinite(n)) return null;
    if (n < 15 || n > 360) return null;
    if (n % 15 !== 0) return null;
    return n;
  })();
  const overrideDurationValid =
    overrideDurationMinutes === "" || parsedOverrideDuration != null;
  const targetValid = !showSelector || eligible.some((p) => p.id === target);
  const assignedName = showSelector
    ? (eligible.find((p) => p.id === target)?.displayName ?? "")
    : currentPractitionerName;
  const canBook = !booking && !!selectedClient && !!serviceId && targetValid && (
    overrideEnabled
      ? overrideTimeValid && overrideConfirmed && overrideDurationValid
      : !!pickedSlot && !loadingSlots && !loadingPractitioners
  );

  function handleCreateClient() {
    const name = newClientName.trim();
    if (!name) {
      setNewClientError("Name is required.");
      return;
    }
    setNewClientError(null);
    const fd = new FormData();
    fd.set("name", name);
    if (newClientEmail.trim()) fd.set("email", newClientEmail.trim());
    if (newClientPhone.trim()) fd.set("phone", newClientPhone.trim());
    if (newClientPronouns.trim()) fd.set("pronouns", newClientPronouns.trim());
    startCreatingClient(async () => {
      const r = await createClientForCalendarBookingAction(fd);
      if (!r.ok) {
        setNewClientError(r.error);
        return;
      }
      setExtraClients((prev) => [r.client, ...prev]);
      setSelectedClient(r.client);
      setClientMode("search");
      setClientQuery("");
      setNewClientName("");
      setNewClientEmail("");
      setNewClientPhone("");
      setNewClientPronouns("");
      setNewClientError(null);
    });
  }

  function handleSubmit() {
    if (!selectedClient || !serviceId) return;
    if (showSelector && !eligible.some((p) => p.id === target)) return;
    if (overrideEnabled) {
      if (!overrideTimeValid || !overrideConfirmed) return;
    } else if (!pickedSlot) {
      return;
    }
    setError(null);
    const fd = new FormData();
    fd.set("client_id", selectedClient.id);
    fd.set("service_id", serviceId);
    if (showSelector && target) fd.set("practitioner_id", target);
    if (overrideEnabled) {
      fd.set("local_date", draft!.localDate);
      fd.set("local_time", overrideLocalTime);
      if (overrideOccurrence) fd.set("local_occurrence", overrideOccurrence);
      fd.set("allow_outside_availability", "true");
      if (parsedOverrideDuration != null) {
        fd.set(
          "duration_minutes_override",
          String(parsedOverrideDuration),
        );
      }
    } else {
      fd.set("starts_at", pickedSlot!.start);
    }
    if (notes.trim().length > 0) fd.set("notes", notes);
    send(fd);
  }

  function keepBoth(ack: string) {
    const fd = askedRef.current;
    if (!fd) return;
    setError(null);
    fd.set(SAME_DAY_ACK_FIELD, ack);
    send(fd);
  }

  function send(fd: FormData) {
    const targetDate = draft!.localDate;
    startBooking(async () => {
      const r = await bookAppointmentForClientAction(fd);
      if (!r.ok && "sameDay" in r) {
        askedRef.current = fd;
        setSameDay(r.sameDay);
        return;
      }
      setSameDay(null);
      if (!r.ok) {
        setError(r.error);
        setOverrideEnabled(false);
        setOverrideConfirmed(false);
        autoOverrideRef.current = false;
        if (!overrideEnabled) {
          const refetch = await fetchSlotsForClientBookingAction({
            serviceId,
            date: targetDate,
            practitionerId: showSelector ? target : undefined,
          });
          if (refetch.ok) {
            setSlots(refetch.slots);
            setPickedSlot(null);
          }
        }
        return;
      }
      if (rebook) {
        if (!r.clientEmail) {
          router.replace(rebook.dashboardHref);
          return;
        }
        const back = new URL(rebook.dashboardHref, window.location.origin);
        back.searchParams.set("client_email", r.clientEmail);
        back.searchParams.set("rebooked", rebook.appointmentId);
        router.replace(`${back.pathname}${back.search}${back.hash}`);
        return;
      }
      if (r.clientEmail) {
        router.push(`/calendar/${r.appointmentId}?client_email=${r.clientEmail}`);
        return;
      }
      router.refresh();
      onClose();
      onBooked?.();
    });
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="New appointment"
      className="fixed inset-0 z-50 flex items-stretch justify-end"
    >
      <button
        type="button"
        aria-label="Close drawer"
        disabled={booking}
        onClick={onClose}
        className="absolute inset-0 bg-black/30 backdrop-blur-[1px]"
      />

      <div
        ref={panelRef}
        tabIndex={-1}
        className="relative flex h-full w-full flex-col gap-5 overflow-y-auto bg-white p-6 shadow-xl outline-hidden dark:bg-neutral-950 sm:w-[440px]"
      >
        <header className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wider text-neutral-500">
              New appointment
            </p>
            <h2 className="mt-1 text-lg font-semibold tracking-tight">
              {formattedDate}
            </h2>
            <p className="mt-0.5 text-sm text-neutral-600 dark:text-neutral-400">
              {dragEndTimeLabel
                ? `${formattedTime} to ${dragEndTimeLabel} (${dragDurationForHeader} min)`
                : `clicked at ${formattedTime}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={booking}
            aria-label="Close"
            className={buttonClasses({ variant: "secondary", size: "sm" })}
          >
            Esc
          </button>
        </header>

        <section className="flex flex-col gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Client
          </span>
          {selectedClient ? (
            <div className="flex items-center justify-between gap-3 rounded-md border border-neutral-300 px-3 py-2 text-sm dark:border-neutral-700">
              <div className="min-w-0">
                <div className="truncate font-medium">{clientDisplayName(selectedClient)}</div>
                {(selectedClient.email || selectedClient.phone) && (
                  <div className="truncate text-xs text-neutral-500">
                    {[selectedClient.email, selectedClient.phone]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                )}
              </div>
              {!rebook && <button
                type="button"
                onClick={() => {
                  setSelectedClient(null);
                  setClientQuery("");
                }}
                className={cx(CONTROL_MIN_TOUCH, "shrink-0 text-xs text-neutral-500", TEXT_LINK_FEEDBACK)}
              >
                Change
              </button>}
            </div>
          ) : (
            <>
              <div
                role="tablist"
                aria-label="Client source"
                className="flex gap-1 rounded-md border border-neutral-200 bg-neutral-50 p-1 text-xs dark:border-neutral-800 dark:bg-neutral-900"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={clientMode === "search"}
                  onClick={() => setClientMode("search")}
                  className={`${CONTROL_MIN_TOUCH} ${CONTROL_COMPACT_FINE_POINTER} ${NAV_ROW_FOCUS} flex-1 rounded-md px-3 transition ${
                    clientMode === "search"
                      ? "bg-white font-medium text-neutral-900 shadow-sm dark:bg-neutral-950 dark:text-neutral-100"
                      : "text-neutral-600 hover:bg-white/70 hover:text-neutral-900 active:bg-white dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100 dark:active:bg-neutral-700"
                  }`}
                >
                  Search existing
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={clientMode === "new"}
                  onClick={() => setClientMode("new")}
                  className={`${CONTROL_MIN_TOUCH} ${CONTROL_COMPACT_FINE_POINTER} ${NAV_ROW_FOCUS} flex-1 rounded-md px-3 transition ${
                    clientMode === "new"
                      ? "bg-white font-medium text-neutral-900 shadow-sm dark:bg-neutral-950 dark:text-neutral-100"
                      : "text-neutral-600 hover:bg-white/70 hover:text-neutral-900 active:bg-white dark:text-neutral-400 dark:hover:bg-neutral-800 dark:hover:text-neutral-100 dark:active:bg-neutral-700"
                  }`}
                >
                  Add a new client
                </button>
              </div>

              {clientMode === "search" ? (
                <>
                  <input
                    type="search"
                    aria-label="Find existing client"
                    value={clientQuery}
                    onChange={(e) => setClientQuery(e.target.value)}
                    placeholder="Find existing client"
                    autoComplete="off"
                    autoCapitalize="none"
                    className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
                  />
                  {clientMatches.length === 0 ? (
                    <p className="rounded-md border border-dashed border-neutral-300 px-3 py-3 text-xs text-neutral-500 dark:border-neutral-700">
                      No clients match.
                    </p>
                  ) : (
                    <ul className="max-h-56 divide-y divide-neutral-200 overflow-y-auto rounded-md border border-neutral-200 dark:divide-neutral-800 dark:border-neutral-800">
                      {clientMatches.map((c) => (
                        <li key={c.id}>
                          <button
                            type="button"
                            onClick={() => setSelectedClient(c)}
                            className={cx("min-h-11 pointer-fine:min-h-0 flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm", NAV_ROW_FEEDBACK)}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="truncate font-medium">{clientDisplayName(c)}</div>
                              {(c.email || c.phone) && (
                                <div className="truncate text-xs text-neutral-500">
                                  {[c.email, c.phone].filter(Boolean).join(" · ")}
                                </div>
                              )}
                            </div>
                            <span className="text-xs text-neutral-400">›</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {totalMatches > clientMatches.length && (
                    <p className="text-[11px] text-neutral-500">
                      Showing first {clientMatches.length} of {totalMatches}.
                      Keep typing to narrow down.
                    </p>
                  )}
                </>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="text-[11px] text-neutral-500">
                    Create a basic client record now. You can finish their full
                    profile later.
                  </p>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] uppercase tracking-wider text-neutral-500">
                      Name <span aria-hidden="true">*</span>
                    </span>
                    <input
                      type="text"
                      value={newClientName}
                      onChange={(e) => setNewClientName(e.target.value)}
                      placeholder="Full name"
                      autoComplete="off"
                      required
                      className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
                    />
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] uppercase tracking-wider text-neutral-500">
                        Email
                      </span>
                      <input
                        type="email"
                        value={newClientEmail}
                        onChange={(e) => setNewClientEmail(e.target.value)}
                        placeholder="name@example.com"
                        autoComplete="off"
                        className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] uppercase tracking-wider text-neutral-500">
                        Phone
                      </span>
                      <input
                        type="tel"
                        value={newClientPhone}
                        onChange={(e) => setNewClientPhone(e.target.value)}
                        placeholder="555-0100"
                        autoComplete="off"
                        className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
                      />
                    </label>
                  </div>
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] uppercase tracking-wider text-neutral-500">
                      Pronouns
                    </span>
                    <input
                      type="text"
                      value={newClientPronouns}
                      onChange={(e) => setNewClientPronouns(e.target.value)}
                      placeholder="she/her"
                      autoComplete="off"
                      className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
                    />
                  </label>
                  {newClientError && (
                    <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
                      {newClientError}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={handleCreateClient}
                    disabled={creatingClient || newClientName.trim().length === 0}
                    className={buttonClasses({ variant: "secondary", className: "self-start" })}
                  >
                    {creatingClient ? "Adding…" : "Add client"}
                  </button>
                </div>
              )}
            </>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Service
          </span>

          {selectedClient && loadingLastService && (
            <p className="text-xs text-neutral-500">Loading last service…</p>
          )}
          {selectedClient &&
            !loadingLastService &&
            lastService &&
            services.some((s) => s.id === lastService.serviceId) && (
              <div className="flex flex-col gap-1.5 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2.5 dark:border-neutral-800 dark:bg-neutral-900">
                <p className="text-xs font-medium text-neutral-800 dark:text-neutral-200">
                  Rebook last service?
                </p>
                <p className="text-xs text-neutral-600 dark:text-neutral-400">
                  Last time: {lastService.durationMinutes} min{" "}
                  {lastService.serviceName} ·{" "}
                  {formatLocalDate(lastService.lastLocalDate)}
                </p>
                <button
                  type="button"
                  onClick={() => setServiceId(lastService.serviceId)}
                  className={buttonClasses({ variant: "secondary", size: "sm", className: "self-start" })}
                >
                  Use this service
                </button>
              </div>
            )}

          {differentPreviousDuration !== null && (
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Previous visit · {differentPreviousDuration} min. Standard booking · {selectedService?.default_duration_minutes} min.
              {rebookDuration === null && " The previous duration is outside the supported custom booking range."}
            </p>
          )}
          {services.length === 0 ? (
            <p className="rounded-md border border-dashed border-neutral-300 px-3 py-3 text-xs text-neutral-500 dark:border-neutral-700">
              No active services. Add one in Settings → Services.
            </p>
          ) : (
            <select
              aria-label="Service"
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
            >
              {rebook && !firstServiceId && <option value="">Choose an active service</option>}
              {serviceGroups.map((group) =>
                serviceGroups.length === 1 && group.modality === null ? (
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
          )}
        </section>

        {showSelector && (
          <section className="flex flex-col gap-2">
            <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
              Practitioner
            </span>
            {loadingPractitioners ? (
              <p className="text-sm text-neutral-500">Loading practitioners…</p>
            ) : eligibleError ? (
              <p className="text-sm text-red-600 dark:text-red-400">{eligibleError}</p>
            ) : eligible.length === 0 ? (
              <p className="text-sm text-neutral-500">
                No practitioner is set up for this service.
              </p>
            ) : (
              <select
                value={target}
                onChange={(e) => setTarget(e.target.value)}
                aria-label="Practitioner"
                className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
              >
                {!target && <option value="">Choose a practitioner</option>}
                {eligible.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            )}
          </section>
        )}

        <section className="flex flex-col gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Available times
          </span>
          <label className="flex cursor-pointer items-start gap-2 rounded-md border border-neutral-200 p-3 text-xs dark:border-neutral-800">
            <input
              type="checkbox"
              checked={overrideEnabled}
              onChange={(e) => {
                setOverrideEnabled(e.target.checked);
                if (!e.target.checked) {
                  setOverrideConfirmed(false);
                }
                markOverrideExplicit();
              }}
              className="mt-0.5 h-4 w-4 flex-none rounded border-neutral-400"
            />
            <span>
              <span className="font-medium">
                Outside your regular availability
              </span>
              <span className="block text-neutral-500">
                Book at a time outside your published hours. Public booking
                stays unchanged.
              </span>
            </span>
          </label>

          {overrideEnabled ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1">
                  <span
                    className="text-xs text-neutral-600 dark:text-neutral-400"
                    id="override-time-label"
                  >
                    Start (studio local)
                  </span>
                  <input
                    id="override-time"
                    aria-labelledby="override-time-label"
                    type="time"
                    step={900}
                    value={overrideLocalTime}
                    onChange={(e) => {
                      setOverrideLocalTime(e.target.value);
                      setOverrideOccurrence(null);
                      markOverrideExplicit();
                    }}
                    className={cx("w-40 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
                  />
                </label>
                {overrideChoice && !overrideChoice.ok && (
                  <LocalTimeProblem
                    problem={overrideChoice}
                    onPick={(option) => {
                      setOverrideLocalTime(option.localTime);
                      setOverrideOccurrence(option.occurrence);
                    }}
                  />
                )}
                {overrideDurationMinutes !== "" && (
                  <label className="flex flex-col gap-1">
                    <span
                      className="text-xs text-neutral-600 dark:text-neutral-400"
                      id="override-duration-label"
                    >
                      Duration (minutes)
                    </span>
                    <input
                      id="override-duration"
                      aria-labelledby="override-duration-label"
                      type="number"
                      min={15}
                      max={360}
                      step={15}
                      value={overrideDurationMinutes}
                      onChange={(e) => {
                        setOverrideDurationMinutes(e.target.value);
                        markOverrideExplicit();
                      }}
                      className={cx("w-28 rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm tabular-nums focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
                    />
                  </label>
                )}
              </div>
              {overrideDurationMinutes !== "" && !overrideDurationValid && (
                <p className="text-[11px] text-red-700 dark:text-red-400">
                  Duration must be a 15-minute multiple between 15 and 360.
                </p>
              )}
              {overrideDurationMinutes !== "" && (
                <p className="text-[11px] text-neutral-600 dark:text-neutral-400">
                  This custom duration uses the internal override. Confirm
                  before booking.
                </p>
              )}
              <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
                This appointment will be booked outside your published
                availability. Public booking remains unchanged.
              </div>
              <label className="flex items-start gap-2 text-xs text-neutral-700 dark:text-neutral-300">
                <input
                  type="checkbox"
                  checked={overrideConfirmed}
                  onChange={(e) => {
                    setOverrideConfirmed(e.target.checked);
                    markOverrideExplicit();
                  }}
                  className="mt-0.5 h-4 w-4 flex-none rounded border-neutral-400"
                />
                <span>
                  I understand this is outside my normal availability.
                </span>
              </label>
            </div>
          ) : loadingSlots ? (
            <p className="text-sm text-neutral-500">Loading slots…</p>
          ) : !serviceId ? (
            <p className="text-sm text-neutral-500">
              Pick a service to see times.
            </p>
          ) : slots.length === 0 ? (
            <p className="text-sm text-neutral-500">
              No availability on that day.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {slots.map((slot) => {
                const picked = pickedSlot?.start === slot.start;
                const isHint = slot.startLabel === draft.localTime;
                return (
                  <button
                    key={slot.start}
                    type="button"
                    onClick={() => setPickedSlot(slot)}
                    aria-pressed={picked}
                    className={`${CONTROL_MIN_TOUCH} ${CONTROL_COMPACT_FINE_POINTER} ${FOCUS_RING} ${PRESS_TRANSITION} cursor-pointer rounded-md border px-3 text-sm ${
                      picked
                        ? "border-neutral-900 bg-neutral-900 text-white dark:border-white dark:bg-white dark:text-neutral-900"
                        : isHint
                          ? "border-neutral-500 hover:border-neutral-900 hover:bg-neutral-50 active:bg-neutral-200 dark:border-neutral-500 dark:hover:border-white dark:hover:bg-neutral-900 dark:active:bg-neutral-800"
                          : "border-neutral-300 hover:border-neutral-500 hover:bg-neutral-50 active:bg-neutral-200 dark:border-neutral-700 dark:hover:bg-neutral-900 dark:active:bg-neutral-800"
                    }`}
                  >
                    {slot.startLabel}
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="flex flex-col gap-2">
          <span className="text-xs font-medium uppercase tracking-wider text-neutral-500">
            Notes (optional)
          </span>
          <textarea
            aria-label="Notes"
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Anything to remember about this session?"
            className={cx("rounded-md border border-neutral-300 bg-white px-3 py-2 text-sm placeholder:text-neutral-400 focus:border-neutral-900 dark:border-neutral-700 dark:bg-neutral-950 dark:focus:border-neutral-100", FIELD_FLOOR_AND_RING)}
          />
        </section>

        {error && (
          <p role="alert" className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}

        {assignedName && (
          <p
            className="text-xs text-neutral-500"
            data-testid="assigned-practitioner"
          >
            With {assignedName}
          </p>
        )}

        <footer className="mt-auto flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={booking}
            className={buttonClasses({ variant: "secondary" })}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => handleSubmit()}
            disabled={!canBook}
            className={buttonClasses({ variant: "primary" })}
          >
            {booking ? "Booking…" : "Book appointment"}
          </button>
        </footer>
      </div>
      <SameDayWarningDialog
        warning={sameDay}
        pending={booking}
        onKeepBoth={keepBoth}
        onChooseAnother={() => {
          setSameDay(null);
          setPickedSlot(null);
        }}
      />
    </div>
  );
}
