import type { AppointmentPrepMemory } from "@/lib/sessions/appointment-prep-memory";
import { compactSummary } from "@/lib/dashboard/today-treatment-summary";

export type DashboardPrepSummary = {
  hasTreatment: boolean;
  unavailable: boolean;
  compactSummary: string | null;
  remember: string | null;
  rememberSource: string | null;
};

export function toDashboardPrepSummary(args: {
  memory: AppointmentPrepMemory | null;
  unavailable: boolean;
  planNote: string | null;
  timeZone?: string;
  planSourceLabel?: string | null;
}): DashboardPrepSummary {
  return {
    hasTreatment: args.memory !== null,
    unavailable: args.unavailable,
    compactSummary: args.memory ? compactSummary(args.memory, args.timeZone) : null,
    remember: args.planNote,
    rememberSource: args.planNote ? (args.planSourceLabel ?? null) : null,
  };
}

export type DashboardTreatmentDisclosureSummary = Pick<
  DashboardPrepSummary,
  "hasTreatment" | "unavailable" | "compactSummary"
>;

export function toDisclosureSummary(
  summary: DashboardPrepSummary,
): DashboardTreatmentDisclosureSummary {
  return {
    hasTreatment: summary.hasTreatment,
    unavailable: summary.unavailable,
    compactSummary: summary.compactSummary,
  };
}
