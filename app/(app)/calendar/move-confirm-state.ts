export type MoveMode = "available_slot" | "custom_time";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export function parseCustomMoveTime(value: string): string {
  const text = value.trim();
  const clock = /^((?:[01]\d|2[0-3]):[0-5]\d)(?::00(?:\.0{1,3})?)?$/.exec(text);
  if (clock) return clock[1];

  const meridiem = /^(0?[1-9]|1[0-2]):([0-5]\d)\s*(am|pm)$/i.exec(text);
  if (!meridiem) return "";
  const hour = Number(meridiem[1]) % 12 + (meridiem[3].toLowerCase() === "pm" ? 12 : 0);
  return `${String(hour).padStart(2, "0")}:${meridiem[2]}`;
}

export type MoveConfirmInput = {
  mode: MoveMode;
  submitting: boolean;
  reassignEnabled: boolean;
  eligibleIds: readonly string[];
  holderMustBeValid?: boolean;
  target: string;
  currentPractitionerId: string;
  hasSlot: boolean;
  loadingSlots: boolean;
  date: string;
  customTime: string;
  ackOverride: boolean;
  currentStartsAt: string;
  proposedStartsAt: string | null;
};

export type MoveConfirmState = {
  canConfirm: boolean;
  disabledReason: string | null;
  reassignmentRequired: boolean;
  reassignmentNotice: string | null;
  isReassign: boolean;
  timeChanged: boolean;
};

export const MOVE_REASON = {
  reassignmentRequired: "Choose a practitioner to reassign this appointment.",
  loadingSlots: "Loading available times…",
  chooseSlot: "Choose a new time.",
  chooseDateAndTime: "Choose a date and time.",
  chooseDate: "Choose a date.",
  chooseTime: "Choose a time.",
  acknowledge: "Confirm that you want to override regular availability.",
  noChange: "Choose a different time to move this appointment.",
} as const;

export const MOVE_NOTICE = {
  ineligibleHolder:
    "This appointment's practitioner is no longer active or eligible. Choose a practitioner to reassign it.",
  unassigned: "This appointment has no assigned practitioner. Choose a practitioner to reassign it.",
} as const;

export function isDifferentInstant(current: string, proposed: string | null | undefined): boolean {
  if (!proposed) return false;
  const c = new Date(current).getTime();
  const p = new Date(proposed).getTime();
  if (Number.isNaN(c) || Number.isNaN(p)) return false;
  return c !== p;
}

export function moveConfirmState(input: MoveConfirmInput): MoveConfirmState {
  const {
    mode,
    submitting,
    reassignEnabled,
    eligibleIds,
    holderMustBeValid = true,
    target,
    currentPractitionerId,
    hasSlot,
    loadingSlots,
    date,
    customTime,
    ackOverride,
    currentStartsAt,
    proposedStartsAt,
  } = input;

  const timeChanged = isDifferentInstant(currentStartsAt, proposedStartsAt);

  const targetChosen = !reassignEnabled || (target === "" ? !holderMustBeValid : eligibleIds.includes(target));
  const isReassign = reassignEnabled && !!target && target !== currentPractitionerId;

  const reassignmentRequired = reassignEnabled && holderMustBeValid && !eligibleIds.includes(currentPractitionerId);
  const reassignmentNotice = !reassignmentRequired
    ? null
    : currentPractitionerId
      ? MOVE_NOTICE.ineligibleHolder
      : MOVE_NOTICE.unassigned;

  const blocked = (disabledReason: string | null): MoveConfirmState => ({
    canConfirm: false,
    disabledReason,
    reassignmentRequired,
    reassignmentNotice,
    isReassign,
    timeChanged,
  });

  if (submitting) return blocked(null);

  if (!targetChosen) return blocked(MOVE_REASON.reassignmentRequired);

  if (mode === "available_slot") {
    if (loadingSlots) return blocked(MOVE_REASON.loadingSlots);
    if (!hasSlot) return blocked(MOVE_REASON.chooseSlot);
  } else {
    const validDate = DATE_RE.test(date);
    const validTime = TIME_RE.test(customTime);
    if (!validDate && !validTime) return blocked(MOVE_REASON.chooseDateAndTime);
    if (!validDate) return blocked(MOVE_REASON.chooseDate);
    if (!validTime) return blocked(MOVE_REASON.chooseTime);
    if (!ackOverride) return blocked(MOVE_REASON.acknowledge);
  }

  if (!timeChanged && !isReassign) return blocked(MOVE_REASON.noChange);

  return {
    canConfirm: true,
    disabledReason: null,
    reassignmentRequired,
    reassignmentNotice,
    isReassign,
    timeChanged,
  };
}
