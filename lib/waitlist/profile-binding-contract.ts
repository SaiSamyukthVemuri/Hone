import type {
  AvailabilityPreference,
  ProfileCompletionPatch,
  WaitlistJoinProfile,
  WaitlistCommitPoint,
} from "@/lib/waitlist/join-profile";
import type { MobileCandidate, MobileStanding } from "@/lib/waitlist/join-profile";
import type { SmsConsentSource } from "@/lib/waitlist/prospect-sms-consent";
import type { TreatmentAreaId } from "@/lib/waitlist/treatment-area-catalog";

export type ProfileAdapterCapabilities = {
  singleLegalName?: boolean;
  storesProfileFields: boolean;
  recordsSmsConsent: boolean;
  verifiesMobile: boolean;
  supportsCompletionCapability: boolean;
};

export const NO_PROFILE_ADAPTER = null;

export type BoundProfileAdapter = WaitlistProfileAdapter | typeof NO_PROFILE_ADAPTER;

export type JoinWithProfileInput = {
  studioSlug: string;
  profile: WaitlistJoinProfile;
  mobileCandidate: MobileCandidate;
  consentSource: SmsConsentSource;
};

export type JoinOutcome = { ok: true } | { ok: false; error: string };

export type CompleteProfileInput = {
  capabilityToken: string;
  patch: ProfileCompletionPatch;
  smsOperationalConsent: boolean;
  consentSource: SmsConsentSource;
};

export const COMPLETION_REFUSALS = [
  "not_authorized",
  "invalid_submission",
  "unsupported_commit_point",
  "unavailable",
] as const;

export type CompletionRefusal = (typeof COMPLETION_REFUSALS)[number];

export type CompletionOutcome =
  | { ok: true }
  | { ok: false; code: CompletionRefusal };

export interface WaitlistProfileAdapter {
  readonly capabilities: ProfileAdapterCapabilities;

  joinWithProfile(input: JoinWithProfileInput): Promise<JoinOutcome>;

  completeProfile(input: CompleteProfileInput): Promise<CompletionOutcome>;
}

export const WAIT_04B_PREREQUISITES = [
  "profile_columns",
  "availability_authority_0193",
  "completion_capability_0193",
  "inbound_stop_reaches_entries",
  "areas_stored_as_ids",
  "mobile_verified_before_sms_destination",
  "privacy_policy_describes_activated_collection",
  "server_side_revalidation",
] as const;

export type Wait04bPrerequisite = (typeof WAIT_04B_PREREQUISITES)[number];

export type {
  AvailabilityPreference,
  MobileCandidate,
  MobileStanding,
  ProfileCompletionPatch,
  SmsConsentSource,
  TreatmentAreaId,
  WaitlistCommitPoint,
  WaitlistJoinProfile,
};
