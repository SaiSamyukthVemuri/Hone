"use client";

import { useState, useTransition } from "react";
import { ProfileFields } from "@/components/waitlist/profile-fields";
import { PublicCollectionSubmit } from "@/components/waitlist/public-collection-submit";
import {
  completionDraftFromStored,
  completionPatchFromProfile,
  storedMobilePresent,
  validateJoinProfileDraft,
  type JoinProfileDraft,
  type ProfileCompletionPatch,
  type ProfileFieldErrors,
  type StoredWaitlistProfile,
} from "@/lib/waitlist/join-profile";
import {
  COMPLETE_DONE_HEADING,
  COMPLETE_HEADING,
  COMPLETE_INTRO,
  COMPLETE_POSITION_UNCHANGED,
  COMPLETE_SUBMIT,
  WAITLIST_CONTACT_PROMISE,
} from "@/lib/waitlist/join-copy";

const CARD_BG = "#FAFAF7";
const CARD_BORDER = "#E5E2D9";
const INK = "#0A0A0A";
const MUTED = "#6B6B6B";

export type CompletionSubmitResult = { ok: true } | { ok: false; error: string };

export function CompleteProfilePanel({
  stored,
  studioName,
  onSubmit,
  initialDraft,
  collectsSmsConsent,
}: {
  studioName: string;
  stored: StoredWaitlistProfile;
  collectsSmsConsent: boolean;
  onSubmit: (
    patch: ProfileCompletionPatch,
    smsOperationalConsent: boolean,
  ) => Promise<CompletionSubmitResult>;
  initialDraft?: JoinProfileDraft;
}) {
  const [draft, setDraft] = useState<JoinProfileDraft>(
    initialDraft ?? completionDraftFromStored(stored),
  );
  const mobileOnFile = storedMobilePresent(stored);
  const [errors, setErrors] = useState<ProfileFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, startSubmitting] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);

    const validated = validateJoinProfileDraft(draft);
    if (!validated.ok) {
      setErrors(validated.errors);
      return;
    }
    setErrors({});

    startSubmitting(async () => {
      const result = await onSubmit(
        completionPatchFromProfile(validated.value, stored),
        validated.value.smsOperationalConsent,
      );
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setDone(true);
    });
  }

  if (done) {
    return (
      <div
        className="flex w-full max-w-full flex-col gap-4 p-6"
        style={{ backgroundColor: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
        role="status"
        aria-live="polite"
        data-testid="waitlist-completion-done"
      >
        <h2
          className="font-[var(--font-fraunces)] text-[24px] font-bold leading-tight md:text-[28px]"
          style={{ letterSpacing: "-0.02em" }}
        >
          {COMPLETE_DONE_HEADING}
        </h2>
        <p className="text-[15px] leading-[1.6]" style={{ color: INK }}>
          {WAITLIST_CONTACT_PROMISE}
        </p>
        <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
          {COMPLETE_POSITION_UNCHANGED}
        </p>
      </div>
    );
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      data-testid="waitlist-completion-form"
      className="flex w-full max-w-full flex-col gap-6 p-6"
      style={{ backgroundColor: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
    >
      <div className="flex flex-col gap-3">
        <h2
          className="font-[var(--font-fraunces)] text-[24px] font-bold leading-tight md:text-[28px]"
          style={{ letterSpacing: "-0.02em" }}
        >
          {COMPLETE_HEADING}
        </h2>
        <p className="text-[15px] leading-[1.6]" style={{ color: INK }}>
          {COMPLETE_INTRO}
        </p>
      </div>

      <ProfileFields
        draft={draft}
        errors={errors}
        onChange={setDraft}
        disabled={submitting}
        emailLocked
        mobileLocked={mobileOnFile}
        collectsSmsConsent={collectsSmsConsent}
        showMobileCandidateNote={!mobileOnFile}
      />

      <PublicCollectionSubmit
        collectsSmsConsent={collectsSmsConsent}
        studioName={studioName}
        label={COMPLETE_SUBMIT}
        pendingLabel="Saving…"
        submitting={submitting}
        testId="waitlist-completion-submit"
        supportingLines={[COMPLETE_POSITION_UNCHANGED]}
        error={formError}
      />
    </form>
  );
}
