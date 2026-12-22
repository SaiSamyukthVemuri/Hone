import type { SimulatedRegistration } from "@/lib/sms/kappa-carrier-review";
import { formatSmsSenderNumber } from "@/lib/sms/sender-display";
import { isTollFreeNumber, type SenderApproval, type SenderStatus } from "@/lib/sms/sender-status";
import type { SharedNumberState } from "@/lib/sms/shared-number-setup";

export type SetupStepId = "number" | "details" | "mobile" | "registration" | "approval" | "enabled";

export type SetupStepState =
  | "not_started"
  | "in_progress"
  | "completed"
  | "pending_approval"
  | "action_required"
  | "rejected"
  | "temporarily_unavailable"
  | "active";

export type SetupStep = { id: SetupStepId; label: string; state: SetupStepState; note: string | null };

export const SETUP_STEP_LABEL: Record<SetupStepId, string> = {
  number: "Number selected",
  details: "Studio details confirmed",
  mobile: "Mobile number verified",
  registration: "Registration submitted",
  approval: "Approved by Hone",
  enabled: "Texting enabled",
};

export const SETUP_STATE_LABEL: Record<SetupStepState, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  completed: "Completed",
  pending_approval: "Pending approval",
  action_required: "Action required",
  rejected: "Not approved",
  temporarily_unavailable: "Temporarily unavailable",
  active: "Active",
};

export type SetupFacts = {
  country: "US" | "CA" | null;
  path: "shared" | "own";
  sender: { status: SenderStatus; phoneNumber: string | null } | null | "unreadable";
  resumable: boolean;
  claimedNumber: string | null;
  approval: SenderApproval;
  simulatedRegistration: SimulatedRegistration | null;
  detailsConfirmed: boolean;
  mobileVerified: boolean;
  shared: SharedNumberState["kind"];
  texting: "on" | "off" | "paused";
  openStep: SetupStepId | null;
};

type Answer = readonly [SetupStepState, (string | null)?];

const HOLDS_NO_NUMBER: ReadonlySet<SenderStatus> = new Set(["off", "selecting", "releasing", "released"]);
const SETUP_FINISHED: ReadonlySet<SenderStatus> = new Set(["active", "awaiting_verification", "suspended"]);
const RELOAD = "Hone could not read this just now. Reload to try again.";
const SUPPORT = "Contact Hone support.";
const RESUBMIT = "Correct the details below and submit them again.";
const PAUSED = "Hone has paused this studio's texts. Contact Hone support.";

export function setupSteps(facts: SetupFacts): SetupStep[] {
  const answers = facts.path === "shared" ? sharedAnswers(facts) : ownAnswers(facts);
  return answers.map(([id, [state, note]]) => ({
    id,
    label: SETUP_STEP_LABEL[id],
    state: state === "not_started" && facts.openStep === id ? "in_progress" : state,
    note: note ?? null,
  }));
}

function sharedAnswers(facts: SetupFacts): Array<[SetupStepId, Answer]> {
  const { shared, texting } = facts;
  const requested = shared === "awaiting_approval" || shared === "declined" || shared === "approved";
  const details: Answer = facts.detailsConfirmed || requested ? ["completed"] : shared === "unreadable" ? ["temporarily_unavailable", RELOAD] : ["in_progress"];
  const approval: Record<SharedNumberState["kind"], Answer> = {
    not_requested: ["not_started"],
    awaiting_approval: ["pending_approval", "Hone is reviewing your request."],
    declined: ["rejected", "See the reason below."],
    approved: ["completed"],
    unreadable: ["temporarily_unavailable", RELOAD],
  };
  const enabled: Answer =
    texting === "paused" ? ["action_required", PAUSED]
    : shared !== "approved" ? ["not_started"]
    : texting === "on" ? ["active"]
    : ["in_progress", "Hone approved your studio. The status above says what is left."];
  return [["details", details], ["approval", approval[shared]], ["enabled", enabled]];
}

function ownAnswers(facts: SetupFacts): Array<[SetupStepId, Answer]> {
  const { sender } = facts;
  if (sender === "unreadable") {
    return (["number", "details", "registration", "enabled"] as const).map((id) => [id, ["temporarily_unavailable", RELOAD]]);
  }
  if (!sender && facts.country === null) return [];
  const held = sender && !HOLDS_NO_NUMBER.has(sender.status) ? sender : null;
  const number = held ? (held.phoneNumber ?? facts.claimedNumber) : null;
  const tollFree = number ? isTollFreeNumber(number) : facts.country === "US";
  const finished = held !== null && SETUP_FINISHED.has(held.status);
  const retry = held !== null && !finished && facts.resumable;

  const details: Answer = facts.detailsConfirmed ? ["completed"] : retry ? ["action_required", "Confirm them again to retry."] : ["not_started"];
  // Constraint: a claim is recorded only after the mobile proof is used, and a retry needs a new proof.
  const mobile: Answer =
    facts.mobileVerified || finished || (held !== null && !retry) ? ["completed"]
    : retry ? ["action_required", "Verify it again to retry."]
    : ["not_started"];

  const answers: Array<[SetupStepId, Answer]> = [
    ["number", number ? ["completed", formatSmsSenderNumber(number)] : ["in_progress"]],
  ];
  if (!finished || facts.detailsConfirmed) answers.push(["details", details]);
  if (!tollFree) answers.push(["mobile", mobile]);
  if (held?.status !== "suspended") answers.push(["registration", finished ? registrationAnswer(facts, tollFree) : ["not_started"]]);
  answers.push(["enabled", enabledAnswer(facts, held, finished)]);
  return answers;
}

function registrationAnswer({ approval, simulatedRegistration: simulated }: SetupFacts, tollFree: boolean): Answer {
  if (approval === "approved" || simulated === "Approved" || simulated === "Pending") return ["completed"];
  if (simulated === "Draft") return ["action_required", "Submit the simulated registration below."];
  if (simulated === "Needs changes") return ["rejected", RESUBMIT];
  switch (approval) {
    case "pending":
      return tollFree ? ["completed"] : ["in_progress", "Hone handles this with the carriers. Nothing for you to do."];
    case "not_filed":
      return ["action_required", tollFree ? "Complete the verification below." : SUPPORT];
    case "needs_changes":
      return ["action_required", tollFree ? RESUBMIT : SUPPORT];
    case "rejected":
      return ["rejected", tollFree ? RESUBMIT : SUPPORT];
    case "suspended":
      return ["action_required", SUPPORT];
    case "paused":
      return ["temporarily_unavailable"];
    case "unknown":
      return ["temporarily_unavailable", RELOAD];
  }
}

function enabledAnswer(facts: SetupFacts, held: { status: SenderStatus } | null, finished: boolean): Answer {
  if (facts.texting === "paused" || facts.approval === "paused") return ["action_required", PAUSED];
  if (held?.status === "suspended" || (held?.status === "error" && !facts.resumable)) return ["action_required", SUPPORT];
  if (!finished) return ["not_started"];
  if (facts.texting === "on") return ["active"];
  if (facts.approval === "approved") return ["in_progress", "Your number is approved. The status above says what is left."];
  return facts.approval === "pending" && facts.simulatedRegistration !== "Draft" ? ["pending_approval", "Texts start once the carrier approves your number."] : ["not_started"];
}
