import { useId } from "react";
import { cx, CONTROL_MIN_TOUCH, FOCUS_RING } from "@/components/ui/control-base";
import { TreatmentAreaPicker } from "@/components/waitlist/treatment-area-picker";
import {
  AVAILABILITY_PREFERENCES,
  AVAILABILITY_PREFERENCE_HELP,
  AVAILABILITY_PREFERENCE_LABEL,
  PROFILE_EMAIL_MAX,
  PROFILE_FIRST_NAME_MAX,
  PROFILE_LAST_NAME_MAX,
  PROFILE_MOBILE_MAX,
  type AvailabilityPreference,
  type JoinProfileDraft,
  type ProfileFieldErrors,
} from "@/lib/waitlist/join-profile";
import {
  SMS_OPERATIONAL_CONSENT_DECLINED_NOTE,
  SMS_OPERATIONAL_CONSENT_FIELD,
  SMS_OPERATIONAL_CONSENT_LABEL,
} from "@/lib/waitlist/prospect-sms-consent";
import {
  AVAILABILITY_HELP,
  AVAILABILITY_LEGEND,
  MOBILE_CANDIDATE_NOTE,
  MOBILE_ON_FILE_NOTE,
  MOBILE_ON_FILE_UNUSABLE,
} from "@/lib/waitlist/join-copy";
import type { TreatmentAreaId } from "@/lib/waitlist/treatment-area-catalog";

const CARD_BORDER = "#E5E2D9";
const INK = "#0A0A0A";
const MUTED = "#6B6B6B";

function TextField({
  id,
  label,
  value,
  onChange,
  error,
  type,
  autoComplete,
  inputMode,
  maxLength,
  disabled,
  testId,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  error?: string;
  type: string;
  autoComplete: string;
  inputMode?: "text" | "email" | "tel";
  maxLength: number;
  disabled: boolean;
  testId: string;
}) {
  const errorId = `${id}-error`;
  return (
    <div className="flex w-full flex-col gap-1">
      <label htmlFor={id} className="text-[12px] uppercase tracking-[0.1em]" style={{ color: MUTED }}>
        {label} <span aria-hidden="true">*</span>
      </label>
      <input
        id={id}
        data-testid={testId}
        type={type}
        required
        autoComplete={autoComplete}
        inputMode={inputMode}
        maxLength={maxLength}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : undefined}
        className={cx(
          "w-full max-w-full bg-transparent py-2 text-[16px] outline-none",
          FOCUS_RING,
        )}
        style={{ borderBottom: `1px solid ${error ? "#DC2626" : INK}`, color: INK }}
      />
      {error && (
        <span id={errorId} role="alert" className="text-[13px] text-red-600">
          {error}
        </span>
      )}
    </div>
  );
}

export function ProfileFields({
  draft,
  errors,
  onChange,
  disabled = false,
  emailLocked = false,
  mobileLocked = false,
  showMobileCandidateNote = false,
  singleNameOption = false,
  collectsSmsConsent,
}: {
  draft: JoinProfileDraft;
  errors: ProfileFieldErrors;
  onChange: (next: JoinProfileDraft) => void;
  disabled?: boolean;
  collectsSmsConsent: boolean;
  emailLocked?: boolean;
  mobileLocked?: boolean;
  showMobileCandidateNote?: boolean;
  singleNameOption?: boolean;
}) {
  const firstId = useId();
  const lastId = useId();
  const emailId = useId();
  const mobileId = useId();
  const mobileLockedLabelId = useId();
  const mobileLockedErrorId = useId();
  const mobileOnFileNoteId = useId();
  const availabilityHelpId = useId();
  const availabilityErrorId = useId();
  const consentId = useId();
  const consentNoteId = useId();
  const singleNameId = useId();

  return (
    <div className="flex w-full max-w-full flex-col gap-5" data-testid="waitlist-profile-fields">
      <div className="flex w-full flex-col gap-5 sm:flex-row sm:gap-4">
        <TextField
          id={firstId}
          testId="waitlist-field-first-name"
          label="First name"
          type="text"
          autoComplete="given-name"
          maxLength={PROFILE_FIRST_NAME_MAX}
          value={draft.firstName}
          error={errors.firstName}
          disabled={disabled}
          onChange={(firstName) => onChange({ ...draft, firstName })}
        />
        {!(singleNameOption && draft.singleLegalName) && (
          <TextField
            id={lastId}
            testId="waitlist-field-last-name"
            label="Last name"
            type="text"
            autoComplete="family-name"
            maxLength={PROFILE_LAST_NAME_MAX}
            value={draft.lastName}
            error={errors.lastName}
            disabled={disabled}
            onChange={(lastName) => onChange({ ...draft, lastName })}
          />
        )}
      </div>
      {singleNameOption && (
        <label htmlFor={singleNameId} className="flex items-start gap-2 text-[14px]">
          <input
            id={singleNameId}
            type="checkbox"
            data-testid="waitlist-field-single-name"
            checked={draft.singleLegalName}
            disabled={disabled}
            onChange={(e) =>
              onChange({ ...draft, singleLegalName: e.target.checked, lastName: e.target.checked ? "" : draft.lastName })
            }
          />
          <span>I have one legal name (no last name)</span>
        </label>
      )}

      {emailLocked ? (
        <div className="flex w-full flex-col gap-1" data-testid="waitlist-field-email-locked">
          <span className="text-[12px] uppercase tracking-[0.1em]" style={{ color: MUTED }}>
            Email
          </span>
          <p className="py-2 text-[16px]" style={{ color: INK }}>
            {draft.email}
          </p>
          <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
            Contact the studio if this address needs to change.
          </p>
        </div>
      ) : (
        <TextField
          id={emailId}
          testId="waitlist-field-email"
          label="Email"
          type="email"
          autoComplete="email"
          inputMode="email"
          maxLength={PROFILE_EMAIL_MAX}
          value={draft.email}
          error={errors.email}
          disabled={disabled}
          onChange={(email) => onChange({ ...draft, email })}
        />
      )}

      {mobileLocked ? (
        <div
          className="flex w-full flex-col gap-1"
          data-testid="waitlist-field-mobile-locked"
          role="group"
          aria-labelledby={mobileLockedLabelId}
          aria-describedby={errors.mobile ? mobileLockedErrorId : mobileOnFileNoteId}
        >
          <span
            id={mobileLockedLabelId}
            className="text-[12px] uppercase tracking-[0.1em]"
            style={{ color: MUTED }}
          >
            Mobile
          </span>
          <p className="py-2 text-[16px]" style={{ color: INK }}>
            {draft.mobile}
          </p>
          {errors.mobile ? (
            <span
              id={mobileLockedErrorId}
              role="alert"
              data-testid="waitlist-field-mobile-locked-error"
              className="text-[13px] leading-[1.6] text-red-600"
            >
              {MOBILE_ON_FILE_UNUSABLE}
            </span>
          ) : (
            <p
              id={mobileOnFileNoteId}
              className="text-[13px] leading-[1.6]"
              style={{ color: MUTED }}
            >
              {MOBILE_ON_FILE_NOTE}
            </p>
          )}
        </div>
      ) : (
        <div className="flex w-full flex-col gap-1">
          <TextField
            id={mobileId}
            testId="waitlist-field-mobile"
            label="Mobile"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            maxLength={PROFILE_MOBILE_MAX}
            value={draft.mobile}
            error={errors.mobile}
            disabled={disabled}
            onChange={(mobile) => onChange({ ...draft, mobile })}
          />
          {showMobileCandidateNote && (
            <p
              className="text-[13px] leading-[1.6]"
              style={{ color: MUTED }}
              data-testid="waitlist-mobile-candidate-note"
            >
              {MOBILE_CANDIDATE_NOTE}
            </p>
          )}
        </div>
      )}

      <TreatmentAreaPicker
        selected={draft.treatmentAreaIds}
        error={errors.treatmentAreaIds ?? null}
        disabled={disabled}
        onToggle={(id: TreatmentAreaId, next: boolean) => {
          const kept = draft.treatmentAreaIds.filter((existing) => existing !== id);
          onChange({
            ...draft,
            treatmentAreaIds: next ? [...kept, id] : kept,
          });
        }}
      />

      <fieldset
        className="flex w-full max-w-full flex-col gap-2 border-0 p-0"
        data-testid="waitlist-availability"
        aria-describedby={
          errors.availabilityPreference
            ? `${availabilityHelpId} ${availabilityErrorId}`
            : availabilityHelpId
        }
        aria-invalid={errors.availabilityPreference ? true : undefined}
        disabled={disabled}
      >
        <legend className="text-[12px] uppercase tracking-[0.1em]" style={{ color: MUTED }}>
          {AVAILABILITY_LEGEND} <span aria-hidden="true">*</span>
        </legend>
        <p
          id={availabilityHelpId}
          className="text-[13px] leading-[1.6]"
          style={{ color: MUTED }}
        >
          {AVAILABILITY_HELP}
        </p>
        {AVAILABILITY_PREFERENCES.map((preference: AvailabilityPreference) => (
          <label
            key={preference}
            data-testid={`waitlist-availability-${preference}`}
            data-selected={draft.availabilityPreference === preference ? "true" : "false"}
            className={cx(
              CONTROL_MIN_TOUCH,
              "w-full cursor-pointer justify-start gap-3 py-1 text-[15px]",
              disabled && "cursor-not-allowed opacity-60",
            )}
            style={{ color: INK }}
          >
            <input
              type="radio"
              name="availability_preference"
              value={preference}
              checked={draft.availabilityPreference === preference}
              disabled={disabled}
              onChange={() => onChange({ ...draft, availabilityPreference: preference })}
              className={cx("h-5 w-5 shrink-0 accent-black", FOCUS_RING)}
            />
            <span>
              {AVAILABILITY_PREFERENCE_LABEL[preference]}{" "}
              <span style={{ color: MUTED }}>
                {AVAILABILITY_PREFERENCE_HELP[preference]}
              </span>
            </span>
          </label>
        ))}
        {errors.availabilityPreference && (
          <span
            id={availabilityErrorId}
            role="alert"
            data-testid="waitlist-availability-error"
            className="text-[13px] text-red-600"
          >
            {errors.availabilityPreference}
          </span>
        )}
      </fieldset>

      {collectsSmsConsent && (
      <div
        className="flex flex-col gap-1 pt-1"
        style={{ borderTop: `1px solid ${CARD_BORDER}` }}
        data-testid="waitlist-sms-consent"
      >
        <label
          htmlFor={consentId}
          className={cx(
            CONTROL_MIN_TOUCH,
            "w-full cursor-pointer items-start justify-start gap-3 py-2 text-[14px] leading-[1.6]",
            disabled && "cursor-not-allowed opacity-60",
          )}
          style={{ color: INK }}
        >
          <input
            id={consentId}
            data-testid="waitlist-field-sms-consent"
            type="checkbox"
            name={SMS_OPERATIONAL_CONSENT_FIELD}
            checked={draft.smsOperationalConsent}
            disabled={disabled}
            onChange={(e) =>
              onChange({ ...draft, smsOperationalConsent: e.target.checked })
            }
            aria-describedby={draft.smsOperationalConsent ? undefined : consentNoteId}
            className={cx("mt-[2px] h-5 w-5 shrink-0 accent-black", FOCUS_RING)}
          />
          <span>{SMS_OPERATIONAL_CONSENT_LABEL}</span>
        </label>
        {!draft.smsOperationalConsent && (
          <p
            id={consentNoteId}
            className="text-[13px] leading-[1.6]"
            style={{ color: MUTED }}
          >
            {SMS_OPERATIONAL_CONSENT_DECLINED_NOTE}
          </p>
        )}
      </div>
      )}
    </div>
  );
}
