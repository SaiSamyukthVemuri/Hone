export const WAITLIST_ENTRY_STATUSES = [
  "waiting",
  "claimed",
  "invited",
  "converted",
  "expired",
  "released",
  "removed",
] as const;

export type WaitlistEntryStatus = (typeof WAITLIST_ENTRY_STATUSES)[number];

export const STATUS_LABEL: Record<WaitlistEntryStatus, string> = {
  waiting: "Waiting",
  claimed: "Ready to invite",
  invited: "Invited",
  converted: "Booked",
  expired: "No response",
  released: "Released",
  removed: "Removed",
};

export const STATUS_MEANING: Record<WaitlistEntryStatus, string> = {
  waiting: "On the waitlist, in the order they joined.",
  claimed: "Ready for an invitation. Nothing has been sent to them yet.",
  invited: "An invitation has been created for them.",
  converted: "They booked. This entry is closed.",
  expired: "This offer expired. Return them to the waitlist to offer new times; they keep their place.",
  released: "Off the waitlist for now.",
  removed: "Taken off the waitlist by the studio. Terminal.",
};

export const ADMISSION_ACTIONS = [
  "claim",
  "expire",
  "release",
  "requeue",
  "remove",
  "close",
] as const;

export type AdmissionAction = (typeof ADMISSION_ACTIONS)[number];

export const ACTION_LABEL: Record<AdmissionAction, string> = {
  claim: "Claim",
  expire: "Record expired",
  release: "Release",
  requeue: "Return to waitlist",
  remove: "Remove from waitlist",
  close: "Close without booking",
};

export const ACTION_RESULT_STATUS: Record<AdmissionAction, WaitlistEntryStatus> = {
  claim: "claimed",
  expire: "expired",
  release: "released",
  requeue: "waiting",
  remove: "removed",
  close: "released",
};

const RELEASE_LABEL: Partial<Record<WaitlistEntryStatus, string>> = {
  claimed: "Set aside",
  invited: "Cancel invitation",
};

const ACTION_HELP: Partial<Record<string, string>> = {
  "release:claimed":
    "Move this person out of Ready to invite. You can return them to the waitlist later.",
  "close:invited":
    "They opened this invitation and never booked. This ends it and moves them to Released, where you can remove them. They cannot be put back on the waitlist, though they can join again themselves. If they have already booked, record that booking instead of closing this.",
};

export function actionHelp(
  action: AdmissionAction,
  status: WaitlistEntryStatus,
): string | null {
  return ACTION_HELP[`${action}:${status}`] ?? null;
}

export function actionLabel(
  action: AdmissionAction,
  status: WaitlistEntryStatus,
): string {
  if (action === "release") return RELEASE_LABEL[status] ?? ACTION_LABEL.release;
  return ACTION_LABEL[action];
}

export type ActionAvailability =
  | { available: true }
  | { available: false; reason: string };

export type AdmissionContext = {
  invitationElapsed?: boolean;
  invitationRedeemed?: boolean;
  invitationFactsUnknown?: boolean;
  declinedByRecipient?: boolean;
};

export function actionAvailability(
  action: AdmissionAction,
  status: WaitlistEntryStatus,
  context: AdmissionContext = {},
): ActionAvailability {
  const label = status === "expired" ? "expired" : STATUS_LABEL[status].toLowerCase();

  if (status === "converted") {
    return {
      available: false,
      reason: "They have already booked. Nothing further is needed here.",
    };
  }
  if (status === "removed") {
    return {
      available: false,
      reason: "This entry was removed from the waitlist and cannot be reopened.",
    };
  }

  switch (action) {
    case "claim":
      if (status === "waiting") return { available: true };
      return {
        available: false,
        reason: `Only a waiting entry can be claimed. This one is ${label}.`,
      };

    case "release":
      if (status === "invited" && context.invitationFactsUnknown) {
        return {
          available: false,
          reason:
            "This invitation could not be checked just now, so it cannot be released safely. Try again shortly.",
        };
      }
      if (status === "invited" && context.invitationRedeemed) {
        return {
          available: false,
          reason: "That invitation has already been used. It can no longer be released.",
        };
      }
      if (status === "claimed" || status === "invited") return { available: true };
      return {
        available: false,
        reason: `There is nothing to release. This entry is ${label}.`,
      };

    case "expire":
      if (status !== "invited") {
        return {
          available: false,
          reason: "There is no invitation on that entry to record as expired.",
        };
      }
      if (context.invitationRedeemed) {
        return {
          available: false,
          reason: "That invitation has already been used, so it cannot expire.",
        };
      }
      if (!context.invitationElapsed) {
        return {
          available: false,
          reason: `This invitation has not run out yet. Use “${actionLabel("release", status)}” to end it early.`,
        };
      }
      return { available: true };

    case "requeue":
      if (status === "released" && context.invitationFactsUnknown) {
        return {
          available: false,
          reason:
            "This entry's invitation could not be checked just now, so it cannot be returned to the waitlist safely. Try again shortly.",
        };
      }
      if (status === "released" && context.invitationRedeemed) {
        return {
          available: false,
          reason:
            "They already used an invitation, so this entry cannot go back on the waitlist. Remove it. They can join again themselves.",
        };
      }
      if (status === "released" || status === "expired") return { available: true };
      if (status === "waiting") {
        return { available: false, reason: "They are already in the queue." };
      }
      return {
        available: false,
        reason: `Release the invitation first, then return them to the queue.`,
      };

    case "close":
      if (status !== "invited") {
        return {
          available: false,
          reason: `There is no used invitation to close. This entry is ${label}.`,
        };
      }
      if (context.invitationFactsUnknown) {
        return {
          available: false,
          reason:
            "This invitation could not be checked just now, so it cannot be closed safely. Try again shortly.",
        };
      }
      if (!context.invitationRedeemed) {
        return {
          available: false,
          reason: `This invitation has not been used yet. Use “${actionLabel("release", status)}” to end it early.`,
        };
      }
      return { available: true };

    case "remove":
      if (status === "claimed" || status === "invited") {
        return {
          available: false,
          reason: `This entry is ${label}. Release it first, then it can be removed.`,
        };
      }
      return { available: true };
  }
}

export function statusMeaning(
  status: WaitlistEntryStatus,
  context: AdmissionContext = {},
): string {
  if (status === "invited") {
    if (context.invitationFactsUnknown) {
      return "An invitation exists. Its current state could not be checked just now.";
    }
    if (context.invitationRedeemed) {
      return "The invitation has been used, but no booking has been recorded yet.";
    }
    if (context.invitationElapsed) {
      return "No response. The invitation ran out and has not been recorded as expired yet. Record it, then return them to the waitlist to offer new times; they keep their place.";
    }
    return "Their invitation is active and has not been used yet.";
  }
  if (status === "released") {
    if (context.invitationFactsUnknown) {
      return "Off the waitlist for now. Whether their invitation was used could not be checked just now.";
    }
    if (context.invitationRedeemed) {
      return "They used their invitation without booking. This entry cannot go back on the waitlist. Remove it, and they can join again themselves.";
    }
    if (context.declinedByRecipient) {
      return "They said the offered times didn’t work. Return them to the waitlist to restore their original place. The same window can’t be offered again, so send a different one.";
    }
    return "Off the waitlist for now. Return them to it to put them back in line.";
  }
  return STATUS_MEANING[status];
}
