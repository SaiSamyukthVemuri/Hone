import { correctionFor, readCarrierAnswer, type Correction } from "./carrier-answer";
import { ownNumberPath } from "./own-number-countries";
import type { PickerResume } from "./sender-picker-copy";
import { isTollFreeNumber, type SenderStatus } from "./sender-status";
import type { SetupPath } from "./setup-consent";
import type { TextingLimit } from "./texting-limit";
import { ownNumberState, startedSender, textingOverview, type TextingFacts, type TextingState, type TextNumber } from "./texting-overview";
import { summarizeRejections, type RejectionSummary } from "./toll-free-rejections";

export type SetupAbility = {
  sharedNumberOpen: boolean;
  ownNumberOpen: boolean;
  carrierFormOpen: boolean;
  resume: PickerResume | null;
};

export type OwnNumberProgress = { state: "setting_up" | "waiting" | "needs_changes"; phone: string | null };

export type Refusal = { correction: Correction; summary: RejectionSummary };

type SetupOptions = readonly [SetupPath, ...SetupPath[]];

export type TextingSetupView =
  | { kind: "closed"; reason: "not_open" | "country_missing" }
  | { kind: "setup"; step: 1; options: SetupOptions }
  | { kind: "setup"; step: 2; path: SetupPath; resume: PickerResume }
  | { kind: "setup"; step: 3 }
  | { kind: "waiting"; path: SetupPath }
  | { kind: "changes_needed"; path: "shared"; reason: string | null; options: SetupOptions }
  | { kind: "changes_needed"; path: "dedicated" | "toll_free"; refusal: Refusal }
  | { kind: "ready"; texting: "on" | "test_site" | "not_live" | `limit_${TextingLimit}`; number: TextNumber | null; unfinished: PickerResume | null; ownNumber: OwnNumberProgress | null }
  | { kind: "stopped"; reason: "paused" | "suspended" | "unreadable" | "setting_up" | "setup_failed"; phone: string | null };

const NOT_OPEN: TextingSetupView = { kind: "closed", reason: "not_open" };
const UNFINISHED: ReadonlySet<TextingState> = new Set(["setting_up", "setup_stopped", "details_needed", "changes_needed"]);
const BETWEEN_NUMBERS: ReadonlySet<SenderStatus> = new Set(["selecting", "releasing"]);

export const pathForNumber = (phone: string | null) => (isTollFreeNumber(phone) ? ("toll_free" as const) : ("dedicated" as const));

// Constraint: a correction is offered only if Twilio takes one and Hone can open its form.
function carrierRefusal(facts: TextingFacts, correctable: boolean, now: Date): Refusal {
  const answer = readCarrierAnswer(facts.carrierReason);
  const correction: Correction = correctable ? correctionFor(facts.approval === "needs_changes" ? "requires_information" : "rejected", answer, now) : { kind: "with_hone" };
  return { correction, summary: summarizeRejections(answer.codes, correction.kind !== "with_hone") };
}

// Constraint: a studio is shown one way, its own number first, so nobody has to choose between kinds of number.
function setupPath(facts: TextingFacts, ability: SetupAbility): SetupPath | null {
  const own = ownNumberPath(facts.country);
  if (ability.ownNumberOpen && own) return own;
  return ability.sharedNumberOpen && facts.country === "CA" && (facts.shared.kind === "not_requested" || facts.shared.kind === "declined") ? "shared" : null;
}

// Constraint: a studio texting from the shared number still has to see what its own number is waiting for.
function ownNumberProgress(facts: TextingFacts, phone: string | null): OwnNumberProgress | null {
  switch (ownNumberState(facts)) {
    case "setting_up":
      return { state: "setting_up", phone };
    case "details_needed":
    case "waiting_for_approval":
      return { state: "waiting", phone };
    case "setup_stopped":
    case "changes_needed":
    case "suspended":
      return { state: "needs_changes", phone };
    default:
      return null;
  }
}

export function textingSetupView(facts: TextingFacts, ability: SetupAbility, now: Date = new Date()): TextingSetupView {
  const overview = textingOverview(facts);
  // Constraint: a number of a way that is closed, such as a Canadian local number, is Hone's to finish.
  const resume = ability.resume && pathForNumber(ability.resume.phoneNumber) === ownNumberPath(facts.country) ? ability.resume : null;
  const own = startedSender(facts);
  const phone = own?.phoneNumber ?? null;
  const path = pathForNumber(phone);
  if (overview.sendingFrom) {
    const texting = facts.delivery === "live" ? "on" : facts.delivery === "practice" ? "test_site" : "not_live";
    return { kind: "ready", texting, number: overview.sendingFrom, unfinished: resume, ownNumber: overview.sendingFrom.kind === "shared" && !resume ? ownNumberProgress(facts, phone) : null };
  }
  // Constraint: every step of a toll-free set-up refuses Canada, so its owner is not sent to one.
  if (facts.country === "CA" && !ownNumberPath("CA") && path === "toll_free" && UNFINISHED.has(overview.state)) return NOT_OPEN;
  switch (overview.state) {
    case "not_live_yet":
      return { kind: "ready", texting: facts.limit ? `limit_${facts.limit}` : "not_live", number: phone ? { kind: "own", phone } : null, unfinished: null, ownNumber: null };
    case "paused":
    case "suspended":
      return { kind: "stopped", reason: overview.state, phone };
    case "unavailable":
      return { kind: "stopped", reason: "unreadable", phone };
    case "setting_up":
    case "setup_stopped":
      if (resume) return { kind: "setup", step: 2, path: pathForNumber(resume.phoneNumber), resume };
      return { kind: "stopped", reason: overview.state === "setting_up" ? "setting_up" : "setup_failed", phone };
    case "details_needed":
      if (path === "dedicated") return { kind: "waiting", path };
      return ability.carrierFormOpen ? { kind: "setup", step: 3 } : { kind: "stopped", reason: "setup_failed", phone };
    case "waiting_for_approval":
      if (!own && !ability.sharedNumberOpen) return NOT_OPEN;
      return { kind: "waiting", path: own ? path : "shared" };
    case "changes_needed":
      return { kind: "changes_needed", path, refusal: carrierRefusal(facts, path === "toll_free" && ability.carrierFormOpen, now) };
    case "not_set_up":
    case "declined": {
      if (facts.sender && facts.sender !== "unreadable" && BETWEEN_NUMBERS.has(facts.sender.status)) return { kind: "stopped", reason: "setting_up", phone: null };
      const open = setupPath(facts, ability);
      if (!open) return facts.country === "missing" ? { kind: "closed", reason: "country_missing" } : NOT_OPEN;
      if (open === "shared" && facts.shared.kind === "declined") return { kind: "changes_needed", path: "shared", reason: facts.shared.reason, options: [open] };
      return { kind: "setup", step: 1, options: [open] };
    }
  }
}
