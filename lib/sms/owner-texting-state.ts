import type { CustomerProfileStatus } from "./provider/types";
import { isTollFreeNumber, type SenderApproval, type SenderStatus, type SenderTexting } from "./sender-status";

export const OWNER_TEXTING_LABEL = {
  setup_not_started: "Setup not started",
  setup_in_progress: "Setup in progress",
  submitted_for_verification: "Submitted for verification",
  verification_pending: "Verification pending",
  additional_information_required: "Additional information required",
  approved: "Approved",
  active: "Active",
  rejected: "Rejected",
  suspended: "Suspended",
} as const;

export type OwnerTextingState = keyof typeof OWNER_TEXTING_LABEL;

export type OwnerTextingGates = {
  eligible: boolean;
  consent: boolean;
  configured: boolean;
  productionAuthorized: boolean;
};

export type OwnerTextingFacts = {
  sender: { status: SenderStatus; phoneNumber: string | null } | null;
  approval: SenderApproval;
  profile: CustomerProfileStatus | null;
  gates: OwnerTextingGates;
};

export type OwnerTextingProjection = {
  state: OwnerTextingState;
  label: (typeof OWNER_TEXTING_LABEL)[OwnerTextingState];
  instruction: string;
  unmetGate: keyof OwnerTextingGates | null;
};

const INSTRUCTION: Record<Exclude<OwnerTextingState, "approved">, string> = {
  setup_not_started: "Choose a toll-free number below to start setting up texting.",
  setup_in_progress: "Finish setup by submitting the verification details below, so the carrier can review your number.",
  submitted_for_verification: "Your business details are with the carrier for review, so finish the toll-free verification below when it opens.",
  verification_pending: "Nothing to do for now: the carrier is reviewing your number, which usually takes a few business days.",
  additional_information_required: "Correct the details the carrier flagged below and submit the verification again.",
  active: "Nothing to do: appointment texts to your clients now leave from your studio's number.",
  rejected: "Correct the details the carrier flagged below and resubmit the verification for the same number.",
  suspended: "Contact Hone support to have your number reviewed, since no texts are sent from it until then.",
};

const APPROVED_INSTRUCTION: Record<keyof OwnerTextingGates, string> = {
  eligible: "Contact Hone support, because texting is paused for your studio even though the carrier approved your number.",
  consent: "Turn on appointment texts under Studio > Text-message preferences, and texting starts from your approved number.",
  configured: "Nothing to do: Hone is finishing your number's setup, and texting starts automatically once it is done.",
  productionAuthorized: "Nothing to do: texting starts automatically from your approved number once Hone switches on live texting.",
};

const LOCAL_NUMBER_INSTRUCTION: Partial<Record<OwnerTextingState, string>> = {
  rejected: "Contact Hone support to correct the registration.",
  additional_information_required: "Contact Hone support to correct the registration.",
};

const UNREADABLE_APPROVAL_INSTRUCTION = "Hone could not read your number's approval just now, so reload this page to see where it stands.";

const UNFINISHED_SETUP_INSTRUCTION: Partial<Record<SenderStatus, string>> = {
  provisioning: "Nothing to do yet: Hone is still setting up your number, and the next step appears here when it is ready.",
  error: "Setup stopped before your number was ready, so follow the step shown below or contact Hone support.",
};

const GATE_ORDER: ReadonlyArray<keyof OwnerTextingGates> = ["eligible", "consent", "configured", "productionAuthorized"];

const SETUP_NOT_STARTED: ReadonlySet<SenderStatus> = new Set(["off", "selecting", "releasing", "released"]);

function verificationState(facts: OwnerTextingFacts): OwnerTextingState {
  switch (facts.approval) {
    case "approved":
      return "approved";
    case "pending":
    case "unknown":
      return "verification_pending";
    case "needs_changes":
      return "additional_information_required";
    case "rejected":
      return "rejected";
    case "suspended":
    case "paused":
      return "suspended";
    case "not_filed":
      return facts.profile === "pending_review" || facts.profile === "in_review" ? "submitted_for_verification" : "setup_in_progress";
  }
}

export function projectOwnerTextingState(facts: OwnerTextingFacts): OwnerTextingProjection {
  const { sender } = facts;
  let state: OwnerTextingState;
  if (!sender || SETUP_NOT_STARTED.has(sender.status)) state = "setup_not_started";
  else if (sender.status === "suspended") state = "suspended";
  else if (sender.status !== "awaiting_verification" && sender.status !== "active") state = "setup_in_progress";
  else state = verificationState(facts);

  const unmetGate = state === "approved" ? (GATE_ORDER.find((g) => !facts.gates[g]) ?? null) : null;
  if (state === "approved" && unmetGate === null && sender?.status === "active") state = "active";

  const instruction =
    state === "approved"
      ? APPROVED_INSTRUCTION[unmetGate ?? "configured"]
      : state === "verification_pending" && facts.approval === "unknown"
        ? UNREADABLE_APPROVAL_INSTRUCTION
      : sender?.phoneNumber && !isTollFreeNumber(sender.phoneNumber) && LOCAL_NUMBER_INSTRUCTION[state]
        ? LOCAL_NUMBER_INSTRUCTION[state]!
      : sender && UNFINISHED_SETUP_INSTRUCTION[sender.status]
        ? UNFINISHED_SETUP_INSTRUCTION[sender.status]!
        : INSTRUCTION[state];
  return { state, label: OWNER_TEXTING_LABEL[state], instruction, unmetGate };
}

// Constraint: an active, approved own number sends without the allowlist; only the shared fallback consults it.
export function ownerTextingConfigured(args: {
  sender: { status: SenderStatus; phoneNumber: string | null } | null;
  approval: SenderApproval;
  allowlisted: boolean;
}): boolean {
  if (!args.sender?.phoneNumber) return false;
  return (args.sender.status === "active" && args.approval === "approved") || args.allowlisted;
}

// Constraint: the sender refuses only on a studio pause; payment country is not a sending gate.
export function ownerTextingEligible(texting: SenderTexting): boolean {
  return texting !== "paused";
}
