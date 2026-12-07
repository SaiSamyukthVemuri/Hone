/**
 * GOLDEN SPEC: the appointment lifecycle shared by public-booking, treatment-memory and self-manage.
 *
 * Models (supabase/migrations):
 *   0010 appointments_status_check ............ the status domain
 *   0152 no_overlapping_appointments_* ........ at most one confirmed appointment per slot
 *   0175 appointment_transition_allowed ........ the edge relation (statusEdges(model) must EQUAL it)
 *   0175 mark_appointment_complete ............. confirmed -> completed, refused before starts_at
 *   0234 public_cancel_appointment_with_token .. client cancel by token, confirmed and future only
 *   0234 reschedule_appointment_v3 ............. original cancelled(kind=rescheduled) + new confirmed, linked both ways
 *   0173/0220 revert_appointment_outcome ....... terminal -> confirmed, blocked when rescheduled or charted
 *   0241 start_session ......................... charting writes a session for the appointment
 *
 * Bounded to two slots and three appointments: enough for a booking, a reschedule
 * into the other slot, and a conflicting second booking.
 */
import type { Machine } from "../machine";

export const STATUSES = ["confirmed", "completed", "cancelled", "no_show"] as const;
export type Status = (typeof STATUSES)[number];
type Slot = "A" | "B";
const SLOTS: Slot[] = ["A", "B"];
const MAX_APPOINTMENTS = 3;

export interface Appt {
  status: Status;
  slot: Slot;
  /** starts_at has passed */
  past: boolean;
  cancelledBy: "client" | "staff" | null;
  kind: "rescheduled" | null;
  /** index of the appointment this one replaced / was replaced by */
  from: number | null;
  to: number | null;
  /** a session (treatment memory) is linked to it */
  charted: boolean;
  /** the client's emailed token for this appointment is still the live one */
  tokenLive: boolean;
}
export type World = { appts: Appt[] };

const set = (w: World, i: number, patch: Partial<Appt>): World => ({ appts: w.appts.map((a, j) => (j === i ? { ...a, ...patch } : a)) });
const slotFree = (w: World, slot: Slot, except = -1) => !w.appts.some((a, j) => j !== except && a.slot === slot && a.status === "confirmed");
const each = (w: World, f: (a: Appt, i: number) => World | null): World[] => w.appts.flatMap((a, i) => f(a, i) ?? []);

const fresh = (slot: Slot, from: number | null = null): Appt => ({ status: "confirmed", slot, past: false, cancelledBy: null, kind: null, from, to: null, charted: false, tokenLive: true });

export const appointmentModel: Machine<World> = {
  name: "appointment",
  init: [{ appts: [] }],
  actions: [
    { name: "publicBook", next: (w) => (w.appts.length >= MAX_APPOINTMENTS ? [] : SLOTS.filter((s) => slotFree(w, s)).map((s) => ({ appts: [...w.appts, fresh(s)] }))) },
    { name: "timePasses", next: (w) => each(w, (a, i) => (a.status === "confirmed" && !a.past ? set(w, i, { past: true }) : null)) },
    { name: "chart", next: (w) => each(w, (a, i) => ((a.status === "confirmed" || a.status === "completed") && !a.charted ? set(w, i, { charted: true }) : null)) },
    { name: "markComplete", next: (w) => each(w, (a, i) => (a.status === "confirmed" && a.past ? set(w, i, { status: "completed" }) : null)) },
    { name: "markNoShow", next: (w) => each(w, (a, i) => (a.status === "confirmed" && a.past ? set(w, i, { status: "no_show" }) : null)) },
    { name: "staffCancel", next: (w) => each(w, (a, i) => (a.status === "confirmed" ? set(w, i, { status: "cancelled", cancelledBy: "staff", tokenLive: false }) : null)) },
    {
      name: "clientCancelByToken",
      next: (w) => each(w, (a, i) => (a.tokenLive && a.status === "confirmed" && !a.past ? set(w, i, { status: "cancelled", cancelledBy: "client", tokenLive: false }) : null)),
    },
    {
      name: "clientRescheduleByToken",
      next: (w) =>
        w.appts.length >= MAX_APPOINTMENTS
          ? []
          : w.appts.flatMap((a, i) =>
              a.tokenLive && a.status === "confirmed" && !a.past
                ? SLOTS.filter((s) => s !== a.slot && slotFree(w, s)).map((s) => {
                    const moved = set(w, i, { status: "cancelled", cancelledBy: "client", kind: "rescheduled", to: w.appts.length, tokenLive: false });
                    return { appts: [...moved.appts, fresh(s, i)] };
                  })
                : [],
            ),
    },
    {
      name: "revertOutcome",
      next: (w) => each(w, (a, i) => (a.status !== "confirmed" && a.to === null && !a.charted && slotFree(w, a.slot, i) ? set(w, i, { status: "confirmed", cancelledBy: null, tokenLive: a.tokenLive }) : null)),
    },
  ],
  invariants: [
    { name: "StatusInDomain", holds: (w) => w.appts.every((a) => (STATUSES as readonly string[]).includes(a.status)) },
    { name: "NoDoubleBooking", holds: (w) => SLOTS.every((s) => w.appts.filter((a) => a.slot === s && a.status === "confirmed").length <= 1) },
    { name: "CompletedOnlyAfterStart", holds: (w) => w.appts.every((a) => a.status !== "completed" || a.past) },
    { name: "NoShowOnlyAfterStart", holds: (w) => w.appts.every((a) => a.status !== "no_show" || a.past) },
    { name: "ClientCancelOnlyBeforeStart", holds: (w) => w.appts.every((a) => a.cancelledBy !== "client" || !a.past) },
    {
      name: "RescheduleLinkedBothWays",
      holds: (w) => w.appts.every((a, i) => (a.kind === "rescheduled") === (a.to !== null) && (a.to === null || w.appts[a.to]?.from === i) && (a.from === null || w.appts[a.from]?.to === i)),
    },
    { name: "RescheduledOriginalStaysCancelled", holds: (w) => w.appts.every((a) => a.kind !== "rescheduled" || a.status === "cancelled") },
    { name: "CancelledTokenIsDead", holds: (w) => w.appts.every((a) => a.status !== "cancelled" || !a.tokenLive) },
  ],
};

export const statusesOf = (w: World): string[] => w.appts.map((a) => a.status);
