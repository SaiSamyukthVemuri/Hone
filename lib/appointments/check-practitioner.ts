export type CheckReason = "no_practitioner" | "inactive_practitioner" | "owner_default" | "booker_session_differs";

export type OpenAppointment = {
  id: string;
  startsAt: string;
  practitionerId: string | null;
  createdByPractitionerId: string | null;
  performedBy: string[];
  linkedSessionCount?: number;
  treatmentStartedAt?: string | null;
};

export type PractitionerLite = {
  id: string;
  role: string;
  active: boolean;
  displayName: string;
  email?: string | null;
};

export type AssignmentPhase = "upcoming" | "date_passed" | "treatment_recorded";

export type CheckItem = {
  id: string;
  startsAt: string;
  isFuture: boolean;
  phase: AssignmentPhase;
  treatmentStartedAt: string | null;
  reasons: CheckReason[];
  currentPractitionerId: string | null;
  createdByPractitionerId: string | null;
  performedBy: string[];
  suggestionPractitionerId: string | null;
};

export function classifyForCheck(
  rows: OpenAppointment[],
  practitioners: PractitionerLite[],
  now: Date,
): CheckItem[] {
  const active = practitioners.filter((p) => p.active);
  const activeOwnerIds = new Set(active.filter((p) => p.role === "owner").map((p) => p.id));
  const multi = active.length > 1;
  const items: CheckItem[] = [];
  for (const r of rows) {
    const reasons: CheckReason[] = [];
    if (r.practitionerId === null) reasons.push("no_practitioner");
    if (r.practitionerId !== null && !active.some((p) => p.id === r.practitionerId)) reasons.push("inactive_practitioner");
    if (r.practitionerId !== null && multi && activeOwnerIds.has(r.practitionerId)) reasons.push("owner_default");
    const other = r.performedBy.find((id) => id !== r.practitionerId) ?? null;
    if (r.practitionerId !== null && r.createdByPractitionerId === r.practitionerId && other !== null) {
      reasons.push("booker_session_differs");
    }
    if (reasons.length === 0) continue;
    const suggestion = other && active.some((p) => p.id === other) ? other : null;
    const isFuture = new Date(r.startsAt).getTime() > now.getTime();
    const phase: AssignmentPhase = (r.linkedSessionCount ?? 0) > 0 ? "treatment_recorded" : isFuture ? "upcoming" : "date_passed";
    items.push({
      id: r.id,
      startsAt: r.startsAt,
      isFuture,
      phase,
      treatmentStartedAt: r.treatmentStartedAt ?? null,
      reasons,
      currentPractitionerId: r.practitionerId,
      createdByPractitionerId: r.createdByPractitionerId,
      performedBy: [...new Set(r.performedBy)].sort(),
      suggestionPractitionerId: suggestion,
    });
  }
  return items.sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

export const CHECK_REASON_TEXT: Record<CheckReason, string> = {
  no_practitioner: "No practitioner is recorded.",
  inactive_practitioner: "The recorded practitioner is no longer on the team.",
  owner_default: "Assigned to the owner; your studio has other practitioners.",
  booker_session_differs: "Assigned to whoever booked it, but the chart was written by someone else.",
};

const GENERIC_NAMES = new Set(["", "practitioner", "unknown"]);

export function practitionerLabel(p: { displayName?: string | null; email?: string | null }): { name: string; email: string | null } {
  const name = (p.displayName ?? "").trim();
  const email = (p.email ?? "").trim() || null;
  if (!GENERIC_NAMES.has(name.toLowerCase())) return { name, email };
  return { name: email ?? "Practitioner", email: null };
}

export const PHASE_TEXT: Record<AssignmentPhase, { heading: string; explain: string }> = {
  upcoming: {
    heading: "Can be reassigned now",
    explain: "These have not started. You can change the practitioner here.",
  },
  date_passed: {
    heading: "Date has passed, no treatment recorded",
    explain:
      "The appointment date is in the past and no treatment is recorded for it. Its practitioner is not changed here. Open the appointment to complete it or mark it a no-show.",
  },
  treatment_recorded: {
    heading: "Treatment recorded",
    explain:
      "A treatment record exists for these, whatever the appointment date. Their practitioner is not changed here, so the chart and the appointment cannot disagree. Open the appointment to complete it.",
  },
};

export type RemovalItem = {
  id: string;
  startsAt: string;
  phase: Extract<AssignmentPhase, "upcoming" | "treatment_recorded">;
  treatmentStartedAt: string | null;
};

export function upcomingForRemoval(rows: OpenAppointment[], practitionerId: string, now: Date): RemovalItem[] {
  return rows
    .filter((r) => r.practitionerId === practitionerId && new Date(r.startsAt).getTime() > now.getTime())
    .map((r) => ({
      id: r.id,
      startsAt: r.startsAt,
      phase: (r.linkedSessionCount ?? 0) > 0 ? ("treatment_recorded" as const) : ("upcoming" as const),
      treatmentStartedAt: r.treatmentStartedAt ?? null,
    }))
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt) || a.id.localeCompare(b.id));
}
