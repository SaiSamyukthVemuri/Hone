import type { AppointmentStatus } from "@/lib/types/database";
import type { CommandCounts } from "@/lib/waitlist/invitation-booking-summary";
import type { CapacityEstimate } from "@/lib/waitlist/consultation-capacity";

export type PlanningVisit = {
  client: string;
  service: string;
  consultation: boolean;
  day: number;
  start: number;
  status: AppointmentStatus;
  minutes: number;
  price: number | null;
};

export type IntakeEvidence = {
  consultations: number;
  converted: number;
  repeated: number;
  minutesPerStart: number | null;
  bookedMinutes: number;
  protectedMinutes: number;
  linkedRate: number | null;
};

export function intakeEvidence(visits: readonly PlanningVisit[], serviceId: string | null, invitations: CommandCounts | null = null): IntakeEvidence {
  const clients = new Map<string, PlanningVisit[]>();
  for (const v of visits) {
    if (v.status !== "completed" && v.status !== "confirmed") continue;
    const group = clients.get(v.client) ?? [];
    group.push(v);
    clients.set(v.client, group);
  }
  let consultations = 0, converted = 0, repeated = 0, minutes = 0;
  let bookedMinutes = 0, protectedMinutes = 0;
  const recentConsults: number[] = [];
  for (const group of clients.values()) {
    group.sort((a, b) => a.start - b.start);
    const past = group.filter(v => v.status === "completed" && v.day < 0);
    const first = past[0];
    if (first?.consultation && first.service === serviceId && first.day <= -29) {
      consultations++;
      const treatments = past.filter(v => !v.consultation && v.start > first.start && v.day <= first.day + 28);
      if (treatments.length) converted++;
      if (new Set(treatments.map(v => v.day)).size > 1) repeated++;
      minutes += treatments.reduce((sum, v) => sum + v.minutes, 0);
    }
    const next = group.filter(v => v.day >= 0 && v.day < 28);
    const booked = next.reduce((sum, v) => sum + (v.consultation ? 0 : v.minutes), 0);
    bookedMinutes += booked;
    const recent = past.filter(v => !v.consultation && v.day >= -56);
    const reserve = Math.max(booked, Math.ceil(recent.reduce((sum, v) => sum + v.minutes, 0) / 2));
    protectedMinutes += reserve;
    if (next.some(v => v.consultation) || (first?.consultation && first.day >= -28)) {
      recentConsults.push(reserve);
    }
  }
  const minutesPerStart = consultations >= 10 && converted >= 5 ? Math.ceil(minutes / converted) : null;
  if (minutesPerStart !== null) {
    for (const reserved of recentConsults) protectedMinutes += Math.max(0, minutesPerStart - reserved);
  }
  const linkedRate = invitations && invitations.invitationsTotal >= 20 && invitations.bookedLinkedLive >= 5 &&
    invitations.peopleInvited === invitations.invitationsTotal && invitations.convertedUnlinked === 0 &&
    invitations.bookedLinkedLive + invitations.bookedThenCancelled <= invitations.invitationsTotal
    ? invitations.bookedLinkedLive / invitations.invitationsTotal : null;
  return { consultations, converted, repeated, minutesPerStart, bookedMinutes, protectedMinutes, linkedRate };
}

export function intakePlan(
  evidence: IntakeEvidence, capacity: CapacityEstimate | null, waiting: number | null,
  hours: number, target: number,
) {
  const { minutesPerStart, protectedMinutes } = evidence;
  if (!capacity || waiting === null || minutesPerStart === null ||
      !Number.isFinite(hours) || hours < 0.1 || hours > 5000 ||
      !Number.isInteger(target) || target < 1 || target > 100) return null;
  const reserved = protectedMinutes + capacity.outstanding * minutesPerStart;
  const budget = Math.floor(hours * 60 * target / 100);
  const remaining = Math.max(0, budget - reserved);
  const starts = Math.floor(remaining / minutesPerStart);
  const consults = Math.ceil(starts * evidence.consultations / evidence.converted);
  return {
    reserved, budget, starts, consults,
    offers: Math.min(starts, capacity.open, waiting),
    prospects: evidence.linkedRate === null ? null : Math.ceil(consults / evidence.linkedRate),
    shortfall: Math.max(0, reserved - budget),
  };
}
