"use client";

import { useState, useTransition } from "react";
import { ProfileFields } from "@/components/waitlist/profile-fields";
import { PublicCollectionSubmit } from "@/components/waitlist/public-collection-submit";
import {
  emptyJoinProfileDraft,
  validateJoinProfileDraft,
  type JoinProfileDraft,
  type ProfileFieldErrors,
  type WaitlistJoinProfile,
} from "@/lib/waitlist/join-profile";
import {
  JOIN_HEADING,
  JOIN_INTRO,
  JOINED_HEADING,
  NOT_A_RESERVATION,
  WAITLIST_CONTACT_PROMISE,
} from "@/lib/waitlist/join-copy";

const CARD_BG = "#FAFAF7";
const CARD_BORDER = "#E5E2D9";
const INK = "#0A0A0A";
const MUTED = "#6B6B6B";

export type JoinSubmitResult = { ok: true } | { ok: false; error: string };

export function WaitlistJoinedPanel({ studioName }: { studioName: string }) {
  return (
    <div
      className="flex w-full max-w-full flex-col gap-4 p-6"
      style={{ backgroundColor: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
      role="status"
      aria-live="polite"
      data-testid="waitlist-joined-panel"
    >
      <h2
        className="font-[var(--font-fraunces)] text-[24px] font-bold leading-tight md:text-[28px]"
        style={{ letterSpacing: "-0.02em" }}
      >
        {JOINED_HEADING}
      </h2>
      <p className="text-[15px] leading-[1.6]" style={{ color: INK }}>
        {WAITLIST_CONTACT_PROMISE}
      </p>
      <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
        {studioName} will be in touch by email.
      </p>
      <p className="text-[13px] leading-[1.6]" style={{ color: MUTED }}>
        {NOT_A_RESERVATION}
      </p>
    </div>
  );
}

export function WaitlistJoinForm({
  studioName,
  onSubmit,
  initialDraft,
  collectsSmsConsent,
}: {
  studioName: string;
  onSubmit: (profile: WaitlistJoinProfile) => Promise<JoinSubmitResult>;
  initialDraft?: JoinProfileDraft;
  collectsSmsConsent: boolean;
}) {
  const [draft, setDraft] = useState<JoinProfileDraft>(
    initialDraft ?? emptyJoinProfileDraft(),
  );
  const [errors, setErrors] = useState<ProfileFieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [joined, setJoined] = useState(false);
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
      const result = await onSubmit(validated.value);
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setJoined(true);
    });
  }

  if (joined) return <WaitlistJoinedPanel studioName={studioName} />;

  return (
    <form
      onSubmit={submit}
      noValidate
      data-testid="waitlist-join-form"
      className="flex w-full max-w-full flex-col gap-6 p-6"
      style={{ backgroundColor: CARD_BG, border: `1px solid ${CARD_BORDER}` }}
    >
      <div className="flex flex-col gap-3">
        <h2
          className="font-[var(--font-fraunces)] text-[24px] font-bold leading-tight md:text-[28px]"
          style={{ letterSpacing: "-0.02em" }}
        >
          {JOIN_HEADING}
        </h2>
        <p className="text-[15px] leading-[1.6]" style={{ color: INK }}>
          {JOIN_INTRO}
        </p>
      </div>

      <ProfileFields
        draft={draft}
        errors={errors}
        onChange={setDraft}
        disabled={submitting}
        collectsSmsConsent={collectsSmsConsent}
        showMobileCandidateNote
      />

      <PublicCollectionSubmit
        collectsSmsConsent={collectsSmsConsent}
        studioName={studioName}
        label="Join waitlist"
        pendingLabel="Joining…"
        submitting={submitting}
        testId="waitlist-join-submit"
        supportingLines={[WAITLIST_CONTACT_PROMISE, NOT_A_RESERVATION]}
        error={formError}
      />
    </form>
  );
}
