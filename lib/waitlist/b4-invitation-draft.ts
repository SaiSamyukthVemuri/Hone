import {
  actionAvailability,
  type ActionAvailability,
  type AdmissionAction,
  type AdmissionContext,
  type WaitlistEntryStatus,
} from "@/lib/waitlist/admission-model";
import {
  SCOPE_UNSUPPORTED_REASON,
  adapterMissingReason,
  type AdapterCapabilities,
  type BookingScope,
  type InviteToBookInput,
} from "@/lib/waitlist/invite-to-book-contract";

export const PRACTITIONER_STATUS_LABEL: Record<WaitlistEntryStatus, string> = {
  waiting: "Waiting",
  claimed: "Ready to invite",
  invited: "Invitation created",
  converted: "Booked",
  expired: "Invitation expired",
  released: "Ready to return",
  removed: "Removed",
};

export function practitionerStatusLabel(
  status: WaitlistEntryStatus,
  rawContext: AdmissionContext = {},
): string {
  const context = normalizeInvitationContext(status, rawContext);
  if (status === "invited" && invitationHasRunOut(context)) {
    return PRACTITIONER_STATUS_LABEL.expired;
  }
  return PRACTITIONER_STATUS_LABEL[status];
}

export function normalizeInvitationContext(
  status: WaitlistEntryStatus,
  context: AdmissionContext | undefined,
): AdmissionContext {
  if (context?.invitationFactsUnknown === true) {
    return { invitationFactsUnknown: true };
  }
  if (status !== "invited") return context ?? {};
  if (context === undefined) return { invitationFactsUnknown: true };
  if (context.invitationRedeemed === true) return context;
  if (
    context.invitationRedeemed === false &&
    typeof context.invitationElapsed === "boolean"
  ) {
    return context;
  }
  return { invitationFactsUnknown: true };
}

export function invitationHasRunOut(context: AdmissionContext): boolean {
  if (context.invitationFactsUnknown) return false;
  if (context.invitationRedeemed) return false;
  return context.invitationElapsed === true;
}

export function practitionerStatusDetail(
  status: WaitlistEntryStatus,
  rawContext: AdmissionContext = {},
): string {
  const context = normalizeInvitationContext(status, rawContext);
  switch (status) {
    case "waiting":
      return "In the queue, waiting for an invitation.";
    case "claimed":
      return "Held for this studio. No invitation has been created yet.";
    case "invited":
      if (context.invitationFactsUnknown) {
        return "An invitation exists. Its current state could not be checked just now.";
      }
      if (context.invitationRedeemed) {
        return "They have used their invitation. This entry stays here until their booking is recorded.";
      }
      if (invitationHasRunOut(context)) {
        return "Their invitation ran out before they booked.";
      }
      return "Their invitation is active and has not been used yet.";
    case "converted":
      return "They booked. Nothing further is needed here.";
    case "expired":
      return "Their invitation ran out before they booked.";
    case "released":
      return "They are out of the queue. Return them to it to invite them again.";
    case "removed":
      return "Taken off the waitlist by the studio.";
  }
}

export function waitlistDomId(entryId: string, suffix: string): string {
  const encoded = entryId.replace(
    /[^A-Za-z0-9]/g,
    (ch) => `_${ch.codePointAt(0)!.toString(16)}_`,
  );
  return `wl-${encoded}-${suffix}`;
}

export const PRACTITIONER_ACTIONS = [
  "invite_to_book",
  "resend_invitation",
  "cancel_invitation",
  "return_to_waitlist",
  "remove_from_waitlist",
] as const;

export type PractitionerAction = (typeof PRACTITIONER_ACTIONS)[number];

export const PRACTITIONER_ACTION_LABEL: Record<PractitionerAction, string> = {
  invite_to_book: "Invite to book",
  resend_invitation: "Replace invitation",
  cancel_invitation: "Cancel invitation",
  return_to_waitlist: "Return to waitlist",
  remove_from_waitlist: "Remove from waitlist",
};

export const DESTRUCTIVE_ACTIONS: ReadonlyArray<PractitionerAction> = [
  "cancel_invitation",
  "remove_from_waitlist",
];

export function delegateFor(
  action: PractitionerAction,
  status: WaitlistEntryStatus,
): AdmissionAction | null {
  switch (action) {
    case "invite_to_book":
      return null;
    case "resend_invitation":
    case "cancel_invitation":
      return "release";
    case "return_to_waitlist":
      if (status === "invited") return "expire";
      if (status === "claimed") return "release";
      return "requeue";
    case "remove_from_waitlist":
      if (status === "invited") return "expire";
      return "remove";
  }
}

export const INVITE_TO_BOOK_STATUSES: ReadonlyArray<WaitlistEntryStatus> = [
  "waiting",
  "claimed",
];

export const UNKNOWN_INVITATION_FAILS_CLOSED =
  "This invitation could not be checked just now, so they cannot be returned to the waitlist safely. Try again shortly.";

function invitationRefusal(
  action: "resend_invitation" | "cancel_invitation",
  context: AdmissionContext,
): ActionAvailability {
  const live = actionAvailability("release", "invited", context);
  if (live.available) return live;

  if (context.invitationFactsUnknown) {
    return {
      available: false,
      reason:
        action === "resend_invitation"
          ? "Their invitation could not be checked just now, so it cannot be replaced safely. Try again shortly."
          : "Their invitation could not be checked just now, so it cannot be canceled safely. Try again shortly.",
    };
  }
  if (context.invitationRedeemed) {
    return {
      available: false,
      reason:
        action === "resend_invitation"
          ? "They have already used their invitation, so there is nothing left to replace."
          : "They have already used their invitation, so it can no longer be canceled.",
    };
  }
  return live;
}

export function practitionerActionAvailability(
  action: PractitionerAction,
  status: WaitlistEntryStatus,
  rawContext: AdmissionContext = {},
): ActionAvailability {
  const context = normalizeInvitationContext(status, rawContext);
  if (status === "converted" || status === "removed") {
    return actionAvailability("claim", status);
  }

  switch (action) {
    case "invite_to_book": {
      if (INVITE_TO_BOOK_STATUSES.includes(status)) return { available: true };
      if (status === "invited") {
        return {
          available: false,
          reason: "An invitation already exists. Replace it or cancel it first.",
        };
      }
      return {
        available: false,
        reason: "Return them to the waitlist first, then you can invite them.",
      };
    }

    case "resend_invitation": {
      if (status !== "invited") {
        return {
          available: false,
          reason: "No invitation has been created for them yet, so there is nothing to replace.",
        };
      }
      if (invitationHasRunOut(context)) {
        return {
          available: false,
          reason:
            "Their invitation has run out. Return them to the waitlist, then invite them again.",
        };
      }
      return invitationRefusal("resend_invitation", context);
    }

    case "cancel_invitation": {
      if (status !== "invited") {
        return {
          available: false,
          reason: "There is no invitation out, so there is nothing to cancel.",
        };
      }
      return invitationRefusal("cancel_invitation", context);
    }

    case "return_to_waitlist": {
      if (status === "invited") {
        if (context.invitationFactsUnknown) {
          return { available: false, reason: UNKNOWN_INVITATION_FAILS_CLOSED };
        }
        const viaExpire = actionAvailability("expire", status, context);
        if (viaExpire.available) return { available: true };
        if (context.invitationRedeemed) {
          return {
            available: false,
            reason:
              "They have already used their invitation. This entry stays here until their booking is recorded.",
          };
        }
        return {
          available: false,
          reason: "Their invitation is still live. Cancel it first, then return them to the waitlist.",
        };
      }
      if (status === "claimed") {
        return actionAvailability("release", status, context);
      }
      return actionAvailability("requeue", status, context);
    }

    case "remove_from_waitlist": {
      const live = actionAvailability("remove", status, context);
      if (live.available) return live;
      if (status === "claimed") {
        return {
          available: false,
          reason: "Return them to the waitlist first, then you can remove them.",
        };
      }
      if (status === "invited") {
        if (context.invitationRedeemed) {
          return {
            available: false,
            reason:
              "They have already used their invitation. This entry stays here until their booking is recorded.",
          };
        }
        if (invitationHasRunOut(context)) {
          return { available: true };
        }
        if (context.invitationFactsUnknown) {
          return {
            available: false,
            reason:
              "Their invitation could not be checked just now, so they cannot be removed safely. Try again shortly.",
          };
        }
        return {
          available: false,
          reason: "Cancel their invitation first, then you can remove them.",
        };
      }
      return live;
    }
  }
}

export type PractitionerActionItem = {
  action: PractitionerAction;
  label: string;
  destructive: boolean;
} & ActionAvailability;

export type EntryActionSurface = {
  primary: PractitionerActionItem | null;
  secondary: ReadonlyArray<PractitionerActionItem>;
};

function item(
  action: PractitionerAction,
  status: WaitlistEntryStatus,
  context: AdmissionContext,
): PractitionerActionItem {
  return {
    action,
    label: PRACTITIONER_ACTION_LABEL[action],
    destructive: DESTRUCTIVE_ACTIONS.includes(action),
    ...practitionerActionAvailability(action, status, context),
  };
}

export function entryActionSurface(
  status: WaitlistEntryStatus,
  rawContext: AdmissionContext = {},
): EntryActionSurface {
  const context = normalizeInvitationContext(status, rawContext);
  if (status === "converted" || status === "removed") {
    return { primary: null, secondary: [] };
  }

  const make = (action: PractitionerAction) => item(action, status, context);

  switch (status) {
    case "waiting":
      return { primary: make("invite_to_book"), secondary: [make("remove_from_waitlist")] };

    case "claimed":
      return {
        primary: make("invite_to_book"),
        secondary: [make("return_to_waitlist"), make("remove_from_waitlist")],
      };

    case "invited": {
      if (invitationHasRunOut(context)) {
        return {
          primary: make("return_to_waitlist"),
          secondary: [make("remove_from_waitlist")],
        };
      }
      return {
        primary: null,
        secondary: [
          make("resend_invitation"),
          make("cancel_invitation"),
          make("remove_from_waitlist"),
        ],
      };
    }

    case "expired":
    case "released":
      return {
        primary: make("return_to_waitlist"),
        secondary: [make("remove_from_waitlist")],
      };
  }
}

export const BOOKING_WINDOW_PRESETS: ReadonlyArray<{
  days: number;
  label: string;
}> = [
  { days: 7, label: "Next 7 days" },
  { days: 14, label: "Next 2 weeks" },
  { days: 30, label: "Next 30 days" },
];

export const DEFAULT_BOOKING_WINDOW_DAYS = 14;

export const WINDOW_DAYS_MIN = 1;
export const WINDOW_DAYS_MAX = 365;

export type AllowedDaysPreset = "every" | "weekdays" | "weekends" | "custom";

export const ALLOWED_DAYS_PRESET_VALUES: Record<
  Exclude<AllowedDaysPreset, "custom">,
  ReadonlyArray<number> | null
> = {
  every: null,
  weekdays: [1, 2, 3, 4, 5],
  weekends: [0, 6],
};

export const ALLOWED_DAYS_PRESET_LABEL: Record<AllowedDaysPreset, string> = {
  every: "Every day",
  weekdays: "Weekdays",
  weekends: "Weekends",
  custom: "Custom weekdays",
};

export const WEEKDAYS_IN_DISPLAY_ORDER: ReadonlyArray<{
  index: number;
  label: string;
}> = [
  { index: 1, label: "Mon" },
  { index: 2, label: "Tue" },
  { index: 3, label: "Wed" },
  { index: 4, label: "Thu" },
  { index: 5, label: "Fri" },
  { index: 6, label: "Sat" },
  { index: 0, label: "Sun" },
];

export type InviteDraft = {
  serviceId: string | null;
  windowDays: number;
  allowedWeekdays: ReadonlyArray<number> | null;
};

export const COMPOSER_FIELD_NAMES = {
  entryId: "entry_id",
  serviceId: "service_id",
  windowDays: "window_days",
  windowDaysCustom: "window_days_custom",
  allowedDaysPreset: "allowed_days_preset",
  allowedWeekdays: "allowed_weekdays",
  allowBeyondEstimate: "allow_beyond_estimate",
  // NO EXPIRY FIELD. `expires_in_hours` and `expires_in_hours_custom` were
  // removed with the question. Their absence is asserted rather than assumed:
  // the composer test proves no control submits under either name, so a
  // practitioner's form data has no way to carry a window.
} as const;

export const CUSTOM_PRESET_VALUE = "custom";

export type InviteComposerAction = (formData: FormData) => void | Promise<void>;

export type InviteSubmission = {
  entryId: string;
  serviceId: string | null;
  windowDays: number | null;
  allowedWeekdays: ReadonlyArray<number> | null;
  beyondEstimate: boolean;
};

function numberOrNull(value: FormDataEntryValue | null): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function presetOrCustom(formData: FormData, preset: string, custom: string): number | null {
  const chosen = formData.get(preset);
  if (chosen === CUSTOM_PRESET_VALUE) return numberOrNull(formData.get(custom));
  return numberOrNull(chosen);
}

export type InviteSubmissionResult =
  | { ok: true; submission: InviteSubmission }
  | { ok: false; reason: "unrecognised_allowed_days_preset" };

export function inviteSubmissionFromFormData(formData: FormData): InviteSubmissionResult {
  const entryId = formData.get(COMPOSER_FIELD_NAMES.entryId);
  const serviceId = formData.get(COMPOSER_FIELD_NAMES.serviceId);
  const service = typeof serviceId === "string" && serviceId !== "" ? serviceId : null;

  const daysPreset = formData.get(COMPOSER_FIELD_NAMES.allowedDaysPreset);
  const recognisedPreset =
    daysPreset === CUSTOM_PRESET_VALUE ||
    (typeof daysPreset === "string" &&
      Object.prototype.hasOwnProperty.call(ALLOWED_DAYS_PRESET_VALUES, daysPreset));
  if (!recognisedPreset) {
    return { ok: false, reason: "unrecognised_allowed_days_preset" };
  }
  const checkedWeekdays = formData
    .getAll(COMPOSER_FIELD_NAMES.allowedWeekdays)
    .map((value) => numberOrNull(value))
    .filter((value): value is number => value !== null);

  return {
    ok: true,
    submission: {
    entryId: typeof entryId === "string" ? entryId : "",
    beyondEstimate: formData.get(COMPOSER_FIELD_NAMES.allowBeyondEstimate) === "true",
    serviceId: service,
    windowDays: presetOrCustom(
      formData,
      COMPOSER_FIELD_NAMES.windowDays,
      COMPOSER_FIELD_NAMES.windowDaysCustom,
    ),
    allowedWeekdays:
      daysPreset === CUSTOM_PRESET_VALUE
        ? checkedWeekdays
        : ALLOWED_DAYS_PRESET_VALUES[daysPreset as Exclude<AllowedDaysPreset, "custom">],
    },
  };
}

export type ComposerState = {
  draft: InviteDraft;
  windowMode: number | typeof CUSTOM_PRESET_VALUE;
  daysMode: AllowedDaysPreset;
};

export type ComposerEvent =
  | { type: "service"; serviceId: string | null }
  | { type: "windowPreset"; preset: number | typeof CUSTOM_PRESET_VALUE }
  | { type: "windowCustom"; days: number }
  | { type: "daysPreset"; preset: AllowedDaysPreset }
  | { type: "weekday"; index: number; checked: boolean };

export function composerIdentity(entryId: string, draft: InviteDraft): string {
  return JSON.stringify([
    entryId,
    draft.serviceId,
    draft.windowDays,
    draft.allowedWeekdays === null ? null : [...draft.allowedWeekdays],
  ]);
}

export function initialComposerState(draft: InviteDraft): ComposerState {
  return {
    draft,
    windowMode: activeWindowPreset(draft.windowDays),
    daysMode: activeAllowedDaysPreset(draft.allowedWeekdays),
  };
}

export function composerReducer(state: ComposerState, event: ComposerEvent): ComposerState {
  switch (event.type) {
    case "service":
      return { ...state, draft: { ...state.draft, serviceId: event.serviceId } };

    case "windowPreset":
      return event.preset === CUSTOM_PRESET_VALUE
        ?
          { ...state, windowMode: CUSTOM_PRESET_VALUE }
        : {
            ...state,
            windowMode: event.preset,
            draft: { ...state.draft, windowDays: event.preset },
          };

    case "windowCustom":
      return { ...state, draft: { ...state.draft, windowDays: event.days } };

    case "daysPreset": {
      if (event.preset === "custom") {
        return {
          ...state,
          daysMode: "custom",
          draft: { ...state.draft, allowedWeekdays: state.draft.allowedWeekdays ?? [] },
        };
      }
      return {
        ...state,
        daysMode: event.preset,
        draft: {
          ...state.draft,
          allowedWeekdays: ALLOWED_DAYS_PRESET_VALUES[event.preset] ?? null,
        },
      };
    }

    case "weekday": {
      const current = state.draft.allowedWeekdays ?? [];
      const next = event.checked
        ? [...current, event.index].sort((a, b) => a - b)
        : current.filter((d) => d !== event.index);
      return { ...state, daysMode: "custom", draft: { ...state.draft, allowedWeekdays: next } };
    }
  }
}

export function emptyDraft(): InviteDraft {
  return {
    serviceId: null,
    windowDays: DEFAULT_BOOKING_WINDOW_DAYS,
    allowedWeekdays: null,
  };
}

export type DraftFieldId = "service" | "window" | "days";

export type DraftValidation =
  | { ok: true; scope: BookingScope }
  | { ok: false; errors: Partial<Record<DraftFieldId, string>> };

export type DraftContext = {
  serviceIds?: ReadonlyArray<string>;
};

const SERVICE_REQUIRED = "Choose the service they can book.";

function isChosenServiceId(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

export function validateDraft(
  draft: InviteDraft,
  { serviceIds }: DraftContext = {},
): DraftValidation {
  const errors: Partial<Record<DraftFieldId, string>> = {};

  if (!isChosenServiceId(draft.serviceId)) {
    errors.service = SERVICE_REQUIRED;
  } else if (serviceIds !== undefined && !serviceIds.includes(draft.serviceId)) {
    errors.service = "That service is no longer available. Choose another.";
  }

  if (
    !Number.isInteger(draft.windowDays) ||
    draft.windowDays < WINDOW_DAYS_MIN ||
    draft.windowDays > WINDOW_DAYS_MAX
  ) {
    errors.window = `Choose a booking window between ${WINDOW_DAYS_MIN} and ${WINDOW_DAYS_MAX} days.`;
  }

  if (draft.allowedWeekdays !== null) {
    if (draft.allowedWeekdays.length === 0) {
      errors.days = "Choose at least one day they can book on.";
    } else if (
      draft.allowedWeekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)
    ) {
      errors.days = "Unrecognised day.";
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const serviceId = draft.serviceId;
  if (!isChosenServiceId(serviceId)) {
    return { ok: false, errors: { service: SERVICE_REQUIRED } };
  }

  return {
    ok: true,
    scope: {
      serviceId,
      windowDays: draft.windowDays,
      allowedWeekdays: draft.allowedWeekdays,
    },
  };
}

export function draftToInviteInput(
  entryId: string,
  draft: InviteDraft,
  context: DraftContext = {},
): InviteToBookInput | null {
  const validation = validateDraft(draft, context);
  if (!validation.ok) return null;
  return { entryId, scope: validation.scope };
}

export function scopeSummary(
  draft: InviteDraft,
  serviceName: string | null,
): string {
  const service = serviceName ? serviceName : "a service they have not chosen yet";
  const window =
    BOOKING_WINDOW_PRESETS.find((p) => p.days === draft.windowDays)?.label ??
    `next ${draft.windowDays} days`;
  const days =
    draft.allowedWeekdays === null
      ? "any day"
      : WEEKDAYS_IN_DISPLAY_ORDER.filter((d) =>
          draft.allowedWeekdays?.includes(d.index),
        )
          .map((d) => d.label)
          .join(", ");
  return `${service}, ${window.toLowerCase()}, ${days}`;
}

export const ACTION_CAPABILITIES: Record<
  PractitionerAction,
  ReadonlyArray<keyof AdapterCapabilities>
> = {
  invite_to_book: [],
  resend_invitation: ["canResend", "enforcesScope"],
  cancel_invitation: ["canCancel"],
  return_to_waitlist: ["canReturnToWaitlist"],
  remove_from_waitlist: ["canRemove"],
};

export type ControlState = {
  disabled: boolean;
  reason: string | null;
};

export function controlState(
  item: PractitionerActionItem,
  capabilities: AdapterCapabilities | null,
): ControlState {
  if (!item.available) return { disabled: true, reason: item.reason };
  if (capabilities === null) {
    return { disabled: true, reason: adapterMissingReason(item.label) };
  }
  const missing = ACTION_CAPABILITIES[item.action].filter((c) => !capabilities[c]);
  if (missing.length > 0) {
    return {
      disabled: true,
      reason: missing.includes("enforcesScope")
        ? SCOPE_UNSUPPORTED_REASON
        : adapterMissingReason(item.label),
    };
  }
  return { disabled: false, reason: null };
}

export function readyToBind(capabilities: AdapterCapabilities | null): boolean {
  return capabilities !== null && capabilities.enforcesScope;
}

export type BookingWindowSelection = number | "custom";

export function activeWindowPreset(windowDays: number): BookingWindowSelection {
  return BOOKING_WINDOW_PRESETS.some((p) => p.days === windowDays) ? windowDays : "custom";
}

function sameDaySet(a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean {
  if (a.length !== b.length) return false;
  const left = new Set(a);
  return b.every((d) => left.has(d)) && left.size === b.length;
}

export function activeAllowedDaysPreset(
  weekdays: ReadonlyArray<number> | null,
): AllowedDaysPreset {
  if (weekdays === null) return "every";
  if (sameDaySet(weekdays, ALLOWED_DAYS_PRESET_VALUES.weekdays!)) return "weekdays";
  if (sameDaySet(weekdays, ALLOWED_DAYS_PRESET_VALUES.weekends!)) return "weekends";
  return "custom";
}

export function sendState(
  draft: InviteDraft,
  capabilities: AdapterCapabilities | null,
  context: DraftContext = {},
): ControlState {
  const validation = validateDraft(draft, context);
  if (!validation.ok) {
    return { disabled: true, reason: "Fix the highlighted fields before sending." };
  }
  if (capabilities === null) {
    return {
      disabled: true,
      reason: adapterMissingReason(PRACTITIONER_ACTION_LABEL.invite_to_book),
    };
  }
  if (!capabilities.enforcesScope) {
    return { disabled: true, reason: SCOPE_UNSUPPORTED_REASON };
  }
  return { disabled: false, reason: null };
}
