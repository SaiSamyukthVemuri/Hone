import type { PickerResume } from "./sender-picker-copy";
import { isTollFreeNumber, type SenderStatus } from "./sender-status";
import type { SetupPath } from "./setup-consent";
import { ownNumberState, startedSender, textingOverview, type TextingFacts, type TextNumber } from "./texting-overview";

export type SetupAbility = {
  ownNumberOpen: boolean;
  carrierFormOpen: boolean;
  resume: PickerResume | null;
};

export type OwnNumberProgress = { state: "setting_up" | "waiting" | "needs_changes"; phone: string | null };

type SetupOptions = readonly [SetupPath, ...SetupPath[]];

export type TextingSetupView =
  | { kind: "closed"; reason: "not_open" | "country_missing" }
  | { kind: "setup"; step: 1; options: SetupOptions }
  | { kind: "setup"; step: 2; path: SetupPath; resume: PickerResume }
  | { kind: "setup"; step: 3 }
  | { kind: "waiting"; path: SetupPath }
  | { kind: "changes_needed"; path: "shared"; reason: string | null; options: SetupOptions }
  | { kind: "changes_needed"; path: "dedicated" | "toll_free"; reason: string; fix: "approval" | "support" }
  | { kind: "ready"; texting: "on" | "test_site" | "not_live"; number: TextNumber | null; unfinished: PickerResume | null; ownNumber: OwnNumberProgress | null }
  | { kind: "stopped"; reason: "paused" | "suspended" | "unreadable" | "setting_up" | "setup_failed"; phone: string | null };

const BETWEEN_NUMBERS: ReadonlySet<SenderStatus> = new Set(["selecting", "releasing"]);

export const pathForNumber = (phone: string | null) => (isTollFreeNumber(phone) ? ("toll_free" as const) : ("dedicated" as const));

// Constraint: the carrier's reason is stored as codes, so the owner reads a sentence with the code for support.
function carrierReason(recorded: string | null): string {
  const codes = recorded?.match(/\d+/g);
  return `The phone carrier needs corrected details.${codes ? ` Code ${codes.join(", ")}.` : ""}`;
}

function setupOptions(facts: TextingFacts, ability: SetupAbility): SetupPath[] {
  const options: SetupPath[] = [];
  if (facts.country === "CA" && (facts.shared.kind === "not_requested" || facts.shared.kind === "declined")) options.push("shared");
  if (ability.ownNumberOpen && facts.country === "CA") options.push("dedicated");
  if (ability.ownNumberOpen && facts.country === "US") options.push("toll_free");
  return options;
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

export function textingSetupView(facts: TextingFacts, ability: SetupAbility): TextingSetupView {
  const overview = textingOverview(facts);
  const { resume } = ability;
  const own = startedSender(facts);
  const phone = own?.phoneNumber ?? null;
  const path = pathForNumber(phone);
  if (overview.sendingFrom) {
    const texting = facts.delivery === "live" ? "on" : facts.delivery === "practice" ? "test_site" : "not_live";
    return { kind: "ready", texting, number: overview.sendingFrom, unfinished: resume, ownNumber: overview.sendingFrom.kind === "shared" && !resume ? ownNumberProgress(facts, phone) : null };
  }
  switch (overview.state) {
    case "not_live_yet":
      return { kind: "ready", texting: "not_live", number: phone ? { kind: "own", phone } : null, unfinished: null, ownNumber: null };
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
      return { kind: "waiting", path: own ? path : "shared" };
    case "changes_needed":
      return { kind: "changes_needed", path, reason: carrierReason(facts.carrierReason), fix: path === "toll_free" && ability.carrierFormOpen ? "approval" : "support" };
    case "not_set_up":
    case "declined": {
      if (facts.sender && facts.sender !== "unreadable" && BETWEEN_NUMBERS.has(facts.sender.status)) return { kind: "stopped", reason: "setting_up", phone: null };
      const [first, ...rest] = setupOptions(facts, ability);
      if (!first) return { kind: "closed", reason: facts.country === "missing" ? "country_missing" : "not_open" };
      if (facts.shared.kind === "declined") return { kind: "changes_needed", path: "shared", reason: facts.shared.reason, options: [first, ...rest] };
      return { kind: "setup", step: 1, options: [first, ...rest] };
    }
  }
}
