import {
  isTreatmentAreaId,
  parseTreatmentAreaIds,
  type TreatmentAreaId,
} from "@/lib/waitlist/treatment-area-catalog";

export const AVAILABILITY_PREFERENCES = ["weekdays", "weekends", "both"] as const;

export type AvailabilityPreference = (typeof AVAILABILITY_PREFERENCES)[number];

export const AVAILABILITY_PREFERENCE_LABEL: Readonly<
  Record<AvailabilityPreference, string>
> = {
  weekdays: "Weekdays",
  weekends: "Weekends",
  both: "Weekdays or weekends",
};

export const AVAILABILITY_PREFERENCE_HELP: Readonly<
  Record<AvailabilityPreference, string>
> = {
  weekdays: "Monday to Friday.",
  weekends: "Saturday and Sunday.",
  both: "Either suits me.",
};

export function isAvailabilityPreference(
  value: unknown,
): value is AvailabilityPreference {
  return (
    typeof value === "string" &&
    (AVAILABILITY_PREFERENCES as ReadonlyArray<string>).includes(value)
  );
}

export const PROFILE_FIRST_NAME_MAX = 60;
export const PROFILE_LAST_NAME_MAX = 60;
export const PROFILE_EMAIL_MAX = 254;
export const PROFILE_MOBILE_MAX = 40;

export const PROFILE_MOBILE_MIN_DIGITS = 7;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const DIGITS_RE = /\d/g;

function digitCount(value: string): number {
  return (value.match(DIGITS_RE) ?? []).length;
}

export type WaitlistJoinProfile = {
  firstName: string;
  lastName: string;
  singleLegalName: boolean;
  email: string;
  mobile: string;
  treatmentAreaIds: ReadonlyArray<TreatmentAreaId>;
  availabilityPreference: AvailabilityPreference;
  smsOperationalConsent: boolean;
};

export type ProfileField =
  | "firstName"
  | "lastName"
  | "email"
  | "mobile"
  | "treatmentAreaIds"
  | "availabilityPreference";

export const REQUIRED_PROFILE_FIELDS: ReadonlyArray<ProfileField> = [
  "firstName",
  "lastName",
  "email",
  "mobile",
  "treatmentAreaIds",
  "availabilityPreference",
];

export type ProfileFieldErrors = Partial<Record<ProfileField, string>>;

export type ProfileValidation =
  | { ok: true; value: WaitlistJoinProfile }
  | { ok: false; errors: ProfileFieldErrors };

export type RawJoinProfileInput = {
  firstName: unknown;
  lastName: unknown;
  singleLegalName?: unknown;
  email: unknown;
  mobile: unknown;
  treatmentAreaIds: unknown;
  availabilityPreference: unknown;
  smsOperationalConsent: unknown;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function validateWaitlistJoinProfile(
  raw: RawJoinProfileInput,
): ProfileValidation {
  const errors: ProfileFieldErrors = {};

  const firstName = asString(raw.firstName);
  if (firstName.length === 0) {
    errors.firstName = "Enter your first name.";
  } else if (firstName.length > PROFILE_FIRST_NAME_MAX) {
    errors.firstName = "Please shorten your first name.";
  }

  const singleLegalName = raw.singleLegalName === true;
  const lastName = asString(raw.lastName);
  if (singleLegalName) {
    if (lastName.length > 0) {
      errors.lastName = "Clear the last name, or untick the one-name option.";
    }
  } else if (lastName.length === 0) {
    errors.lastName = "Enter your last name.";
  } else if (lastName.length > PROFILE_LAST_NAME_MAX) {
    errors.lastName = "Please shorten your last name.";
  }

  const email = asString(raw.email).toLowerCase();
  if (email.length === 0 || email.length > PROFILE_EMAIL_MAX || !EMAIL_RE.test(email)) {
    errors.email = "Enter a valid email address.";
  }

  const mobile = asString(raw.mobile);
  if (mobile.length === 0) {
    errors.mobile = "Enter a mobile number.";
  } else if (mobile.length > PROFILE_MOBILE_MAX) {
    errors.mobile = "Please shorten your mobile number.";
  } else if (digitCount(mobile) < PROFILE_MOBILE_MIN_DIGITS) {
    errors.mobile = "Enter a mobile number we can reach you on.";
  }

  const areas = parseTreatmentAreaIds(raw.treatmentAreaIds);
  if (!areas.ok) {
    errors.treatmentAreaIds =
      areas.code === "empty_selection" || areas.code === "not_an_array"
        ? "Choose at least one area."
        :
          "Choose your areas from the list.";
  }

  const availabilityPreference = raw.availabilityPreference;
  if (!isAvailabilityPreference(availabilityPreference)) {
    errors.availabilityPreference = "Choose when you're generally available.";
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    value: {
      firstName,
      lastName,
      singleLegalName,
      email,
      mobile,
      treatmentAreaIds: areas.ok ? areas.value : [],
      availabilityPreference: isAvailabilityPreference(availabilityPreference)
        ? availabilityPreference
        : "both",
      smsOperationalConsent: raw.smsOperationalConsent === true,
    },
  };
}

export type StoredWaitlistProfile = {
  legacyName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  singleLegalName?: boolean | null;
  email?: string | null;
  mobile?: string | null;
  mobileVerifiedAt?: string | null;
  treatmentAreaIds?: ReadonlyArray<string> | null;
  availabilityPreference?: string | null;
};

export function storedMobilePresent(stored: StoredWaitlistProfile): boolean {
  return typeof stored.mobile === "string" && stored.mobile.trim().length > 0;
}

export type MobileStanding = "absent" | "candidate" | "verified";

export function mobileStanding(stored: StoredWaitlistProfile): MobileStanding {
  if (!storedMobilePresent(stored)) return "absent";
  const verifiedAt = stored.mobileVerifiedAt;
  return typeof verifiedAt === "string" && verifiedAt.trim().length > 0
    ? "verified"
    : "candidate";
}

export function mobileIsVerified(stored: StoredWaitlistProfile): boolean {
  return mobileStanding(stored) === "verified";
}

export const PROFILE_COMPLETE = "PROFILE_COMPLETE" as const;
export const PROFILE_INCOMPLETE = "PROFILE_INCOMPLETE" as const;

export type ProfileCompleteness =
  | { status: typeof PROFILE_COMPLETE }
  | { status: typeof PROFILE_INCOMPLETE; missing: ReadonlyArray<ProfileField> };

function presentString(value: string | null | undefined, max: number): boolean {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

export function assessProfileCompleteness(
  stored: StoredWaitlistProfile,
): ProfileCompleteness {
  const missing: ProfileField[] = [];

  if (!presentString(stored.firstName, PROFILE_FIRST_NAME_MAX)) missing.push("firstName");
  const singleName =
    stored.singleLegalName === true && (stored.lastName ?? "").trim().length === 0;
  if (!singleName && !presentString(stored.lastName, PROFILE_LAST_NAME_MAX)) missing.push("lastName");
  if (!presentString(stored.email, PROFILE_EMAIL_MAX)) missing.push("email");
  if (
    !presentString(stored.mobile, PROFILE_MOBILE_MAX) ||
    digitCount(stored.mobile ?? "") < PROFILE_MOBILE_MIN_DIGITS
  ) {
    missing.push("mobile");
  }

  const areas = stored.treatmentAreaIds;
  if (!Array.isArray(areas) || areas.length === 0 || !areas.every(isTreatmentAreaId)) {
    missing.push("treatmentAreaIds");
  }

  if (!isAvailabilityPreference(stored.availabilityPreference)) {
    missing.push("availabilityPreference");
  }

  return missing.length === 0
    ? { status: PROFILE_COMPLETE }
    : { status: PROFILE_INCOMPLETE, missing };
}

export function isProfileComplete(stored: StoredWaitlistProfile): boolean {
  return assessProfileCompleteness(stored).status === PROFILE_COMPLETE;
}

export function displayName(stored: StoredWaitlistProfile): string {
  const first = (stored.firstName ?? "").trim();
  const last = (stored.lastName ?? "").trim();
  if (first.length > 0 && last.length > 0) return `${first} ${last}`;
  const legacy = (stored.legacyName ?? "").trim();
  if (legacy.length > 0) return legacy;
  return first.length > 0 ? first : last;
}

export type InvitationEligibility =
  | { eligible: true }
  | { eligible: false; reason: "profile_incomplete"; missing: ReadonlyArray<ProfileField> };

export function invitationEligibility(
  stored: StoredWaitlistProfile,
): InvitationEligibility {
  const completeness = assessProfileCompleteness(stored);
  if (completeness.status !== PROFILE_COMPLETE) {
    return {
      eligible: false,
      reason: "profile_incomplete",
      missing: completeness.missing,
    };
  }
  return { eligible: true };
}

type CompletionCore = {
  firstName: string;
  lastName: string;
  singleLegalName?: boolean;
  treatmentAreaIds: ReadonlyArray<TreatmentAreaId>;
  availabilityPreference: AvailabilityPreference;
};

export type ProfileCompletionPatch =
  | (CompletionCore & {
      mobileDisposition: "unchanged";
    })
  | (CompletionCore & {
      mobileDisposition: "candidate_supplied";
      mobileCandidate: string;
    });

export function completionPatchFromProfile(
  profile: WaitlistJoinProfile,
  stored: StoredWaitlistProfile,
): ProfileCompletionPatch {
  const core: CompletionCore = {
    firstName: profile.firstName,
    lastName: profile.lastName,
    singleLegalName: profile.singleLegalName,
    treatmentAreaIds: profile.treatmentAreaIds,
    availabilityPreference: profile.availabilityPreference,
  };
  if (storedMobilePresent(stored)) return { ...core, mobileDisposition: "unchanged" };
  return {
    ...core,
    mobileDisposition: "candidate_supplied",
    mobileCandidate: profile.mobile,
  };
}

export type WaitTimeEstimatorInput = {
  joinedAt: string;
  availabilityPreference: AvailabilityPreference;
  treatmentAreaIds: ReadonlyArray<TreatmentAreaId>;
  aheadInQueue: number | null;
};

export function waitTimeEstimatorInput(
  stored: StoredWaitlistProfile,
  context: { joinedAt: string; aheadInQueue: number | null },
): WaitTimeEstimatorInput | null {
  const areas = stored.treatmentAreaIds;
  if (
    !isAvailabilityPreference(stored.availabilityPreference) ||
    !Array.isArray(areas) ||
    areas.length === 0 ||
    !areas.every(isTreatmentAreaId)
  ) {
    return null;
  }
  return {
    joinedAt: context.joinedAt,
    availabilityPreference: stored.availabilityPreference,
    treatmentAreaIds: areas,
    aheadInQueue: context.aheadInQueue,
  };
}

export type JoinProfileDraft = {
  firstName: string;
  lastName: string;
  singleLegalName: boolean;
  email: string;
  mobile: string;
  treatmentAreaIds: ReadonlyArray<TreatmentAreaId>;
  availabilityPreference: AvailabilityPreference | null;
  smsOperationalConsent: boolean;
};

export function emptyJoinProfileDraft(): JoinProfileDraft {
  return {
    firstName: "",
    lastName: "",
    singleLegalName: false,
    email: "",
    mobile: "",
    treatmentAreaIds: [],
    availabilityPreference: null,
    smsOperationalConsent: false,
  };
}

export function completionDraftFromStored(
  stored: StoredWaitlistProfile,
): JoinProfileDraft {
  const areas = stored.treatmentAreaIds;
  const usableAreas: ReadonlyArray<TreatmentAreaId> =
    Array.isArray(areas) && areas.every(isTreatmentAreaId)
      ? (areas as ReadonlyArray<TreatmentAreaId>)
      : [];
  return {
    firstName: (stored.firstName ?? "").trim(),
    lastName: (stored.lastName ?? "").trim(),
    singleLegalName: stored.singleLegalName === true && (stored.lastName ?? "").trim().length === 0,
    email: (stored.email ?? "").trim(),
    mobile: (stored.mobile ?? "").trim(),
    treatmentAreaIds: usableAreas,
    availabilityPreference: isAvailabilityPreference(stored.availabilityPreference)
      ? stored.availabilityPreference
      : null,
    smsOperationalConsent: false,
  };
}

export function validateJoinProfileDraft(
  draft: JoinProfileDraft,
): ProfileValidation {
  return validateWaitlistJoinProfile({
    firstName: draft.firstName,
    lastName: draft.lastName,
    singleLegalName: draft.singleLegalName,
    email: draft.email,
    mobile: draft.mobile,
    treatmentAreaIds: draft.treatmentAreaIds,
    availabilityPreference: draft.availabilityPreference,
    smsOperationalConsent: draft.smsOperationalConsent,
  });
}

export type WaitlistCommitPoint = "durable_record" | "studio_notification";

export function commitPointFromDurableFlag(durable: boolean): WaitlistCommitPoint {
  return durable ? "durable_record" : "studio_notification";
}

export function profileJoinIsSupported(commitPoint: WaitlistCommitPoint): boolean {
  return commitPoint === "durable_record";
}

export type MobileCandidate = {
  readonly value: string;
  readonly verifiedAt: null;
};

export function mobileCandidateFrom(value: string): MobileCandidate {
  return { value: value.trim(), verifiedAt: null };
}

export function joinMobileCandidate(profile: WaitlistJoinProfile): MobileCandidate {
  return mobileCandidateFrom(profile.mobile);
}

export function mobileIsSendable(input: {
  standing: MobileStanding;
  smsOperationalConsent: boolean;
  suppressed: boolean;
}): boolean {
  if (input.suppressed) return false;
  if (input.standing === "absent") return false;
  return input.smsOperationalConsent;
}
