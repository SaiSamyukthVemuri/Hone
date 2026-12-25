import type { CheckResult, TreatmentAnswer, Unit } from "./words";

export type CheckFact = { result: CheckResult; treatment: TreatmentAnswer; on: string; next_check_on: string | null; source?: string };
export type ApprovalFact = { id: string; starts_on: string | null; ends_on: string | null; unit: Unit; approved: number | null; used: number; booked: number; before: number; own: number | null; letter: boolean };
export type VisitFact = {
  id: string; client_id: string; practitioner_id: string | null; service_id: string | null; status: string; on: string; today: string; at: string; booked_minutes: number;
  chart: { minutes: number; done: boolean; missing_minutes: boolean } | null;
  track_approvals: boolean; check_every_days: number; revision: number | null; coverage: "insurance" | "self_pay" | "none"; uses: number | null;
  case: { id: string; payer: string; payer_id: string; starts_on: string | null; ends_on: string | null; archived: boolean; member: boolean; diagnosis: boolean } | null;
  second_case_id: string | null; approval: ApprovalFact | null; check: CheckFact | null;
};

export type StatusWord = "Insurance" | "Verified" | "Check" | "Expiring" | "Missing" | "Self-pay";
export type Step = "coverage" | "check" | "approval" | "document" | "none";
export type VisitStatus = { word: StatusWord; tone: "neutral" | "success" | "warning"; why: string; step: Step };

const DAY = 86_400_000;
const num = (d: string) => Date.parse(`${d}T00:00:00Z`);
export const daysBetween = (from: string, to: string) => Math.round((num(to) - num(from)) / DAY);
export const addDays = (d: string, n: number) => new Date(num(d) + n * DAY).toISOString().slice(0, 10);
const EXPIRES_SOON_DAYS = 14;
const FEW_LEFT = 2;
const toneOf = { good: "success", plain: "neutral", look: "warning" } as const;

export type CheckState = "Not checked" | "Verified" | "Needs review" | "Expired" | "Inactive" | "Verification unavailable";
// Constraint: only a recorded, recent answer reads as verified; an old or failed one never does.
export function checkState(check: CheckFact | null, today: string, everyDays: number): CheckState {
  if (!check) return "Not checked";
  const due = check.next_check_on ?? addDays(check.on, everyDays);
  if (due < today) return "Expired";
  return { verified: "Verified", needs_review: "Needs review", inactive: "Inactive", unavailable: "Verification unavailable" }[check.result] as CheckState;
}

// Constraint: a policy that is active says nothing about electrolysis, so it never reads as covered.
export function policyWord(check: CheckFact | null, today: string, everyDays: number): { word: string; tone: VisitStatus["tone"] } {
  const state = checkState(check, today, everyDays);
  if (state !== "Verified") return { word: state, tone: toneOf.look };
  if (check?.treatment === "not_covered") return { word: "Not covered", tone: toneOf.look };
  return check?.treatment === "covered" ? { word: "Verified", tone: toneOf.good } : { word: "Policy active", tone: toneOf.plain };
}

export const unitsLeft = (a: Pick<ApprovalFact, "approved" | "used" | "booked">) => (a.approved === null ? null : a.approved - a.used - a.booked);

export function visitStatus(v: VisitFact): VisitStatus {
  const warn = (word: StatusWord, why: string, step: Step): VisitStatus => ({ word, tone: "warning", why, step });
  if (v.coverage === "self_pay") return { word: "Self-pay", tone: "neutral", why: "The client pays for this visit.", step: "none" };
  if (!v.case) return warn("Check", "No insurance on file covers this date.", "coverage");
  if ((v.case.starts_on && v.on < v.case.starts_on) || (v.case.ends_on && v.on > v.case.ends_on)) return warn("Check", "This visit is outside the coverage dates.", "coverage");
  if (!v.case.member) return warn("Missing", "The member number is missing.", "coverage");
  // Constraint: a finished visit is judged on its own day, so an old check never turns it into a warning later.
  const finished = v.status === "completed", asOf = finished ? v.on : v.today;
  const a = v.track_approvals ? v.approval : null;
  if (a) {
    if ((a.starts_on && v.on < a.starts_on) || (a.ends_on && v.on > a.ends_on)) return warn("Check", "This visit is outside the approval dates.", "approval");
    // Constraint: before counts earlier visits only, so the visit that crosses the limit is the one flagged.
    if (a.approved !== null && a.before >= a.approved) return warn("Check", `The approved ${a.unit} are used up.`, "approval");
    if (a.approved !== null && a.own !== null && a.before + a.own > a.approved) return warn("Check", `This visit goes ${a.before + a.own - a.approved} ${a.unit} past the approval.`, "approval");
    if (a.unit === "units" && a.own === null && finished) return warn("Missing", "Say how many approved units this visit used.", "coverage");
    if (!a.letter) return warn("Missing", "The approval letter isn't on file.", "document");
  }
  const state = checkState(v.check, asOf, v.check_every_days);
  if (state !== "Verified") {
    const why = { "Not checked": "Eligibility hasn't been checked.", "Needs review": "The last check needs a second look.", Expired: "The last check is out of date.", Inactive: "The insurer said this policy isn't active.", "Verification unavailable": "The insurer couldn't confirm coverage." }[state];
    return warn("Check", why, "check");
  }
  if (v.check?.treatment === "not_covered") return warn("Check", "The insurer said electrolysis isn't covered.", "check");
  if (finished) return v.check?.treatment === "covered" || a ? covered(v) : plain;
  if (a?.ends_on && a.ends_on >= v.today && daysBetween(v.today, a.ends_on) <= EXPIRES_SOON_DAYS) return warn("Expiring", `The approval ends in ${daysBetween(v.today, a.ends_on)} days.`, "approval");
  const left = a ? unitsLeft(a) : null;
  if (a && left !== null && a.unit === "minutes" && left <= FEW_LEFT * v.booked_minutes) return warn("Expiring", left <= 0 ? "Every approved minute is used or booked." : `${left} approved minutes left.`, "approval");
  if (a && left !== null && left <= FEW_LEFT && a.unit === "visits") return warn("Expiring", left <= 0 ? "Every approved visit is used or booked." : `${left} approved ${left === 1 ? "visit" : "visits"} left.`, "approval");
  return v.check?.treatment === "covered" || a ? covered(v) : plain;
}
const covered = (v: VisitFact): VisitStatus => ({ word: "Verified", tone: "success", why: v.check?.treatment === "covered" ? "Electrolysis is covered, as recorded." : "There is an approval for this visit.", step: "none" });
const plain: VisitStatus = { word: "Insurance", tone: "neutral", why: "The policy is active. Coverage of electrolysis wasn't confirmed.", step: "none" };
export const needsAttention = (s: VisitStatus) => s.step !== "none";
