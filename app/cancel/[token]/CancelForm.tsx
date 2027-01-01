"use client";

import { lostResponse } from "@/lib/actions/action-result";
import { useEffect, useRef, useState } from "react";
import { useSubmissionTransition } from "@/components/use-submission-transition";
import { useRouter } from "next/navigation";
import { CLIENT_PANEL, CLIENT_PRIMARY, CLIENT_SECONDARY, DoneMark } from "@/components/booking/client-visit";
import { FOCUS_RING, UI_TRANSITION, cx } from "@/components/ui/control-base";
import { publicCancelAppointmentAction } from "./actions";
import {
  CANCELLATION_REASONS,
  CANCELLATION_NOTE_MAX_LENGTH,
  RESCHEDULE_NUDGE_REASONS,
  type CancellationReasonValue,
} from "@/lib/booking/cancellation-reasons";
import { useEarlyAnswer } from "@/lib/forms/early-answers";
import { OnlyOnceStarted } from "@/components/forms/only-once-started";

const FIELD = cx("min-h-12 w-full rounded-xl border border-[#cfd0c8] bg-white px-4 py-2.5 text-[16px]", FOCUS_RING, UI_TRANSITION);

type Props = {
  token: string;
  requiresAcknowledgement: boolean;
  presentedPolicyHash: string;
  freeConsultationWaitlistOnly: boolean;
  waitlistBookingSlug: string | null;
  rescheduleEnabled: boolean;
  portalHref: string | null;
};

export function CancelForm({
  token,
  requiresAcknowledgement,
  presentedPolicyHash,
  freeConsultationWaitlistOnly,
  waitlistBookingSlug,
  rescheduleEnabled,
  portalHref,
}: Props) {
  const router = useRouter();
  const [reason, setReason] = useState<"" | CancellationReasonValue>("");
  const [note, setNote] = useState("");
  const [followUpAllowed, setFollowUpAllowed] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const earlyReason = useEarlyAnswer<HTMLSelectElement>((box) => setReason(box.value as typeof reason));
  const earlyNote = useEarlyAnswer<HTMLTextAreaElement>((box) => setNote(box.value));
  const [pending, startTransition] = useSubmissionTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<"cancelled" | null>(null);
  const [notificationUnconfirmed, setNotificationUnconfirmed] = useState(false);

  const rescheduleHref = `/reschedule/${encodeURIComponent(token)}`;

  if (done === "cancelled") {
    return <CancelledSuccess waitlistBookingSlug={waitlistBookingSlug} portalHref={portalHref} notificationUnconfirmed={notificationUnconfirmed} />;
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError(null);
    if (requiresAcknowledgement && !acknowledged) {
      setError(
        "Please review and acknowledge the appointment policies before cancelling.",
      );
      return;
    }
    const fd = new FormData();
    fd.set("token", token);
    if (reason !== "") {
      fd.set("reason", reason);
    }
    if (note.trim().length > 0) {
      fd.set("note", note);
    }
    if (followUpAllowed) {
      fd.set("follow_up_allowed", "true");
    }
    if (requiresAcknowledgement) {
      fd.set("acknowledged_policy", "true");
    }
    fd.set("presented_policy_hash", presentedPolicyHash);
    startTransition(async () => {
      const r = await publicCancelAppointmentAction(fd).catch(
        lostResponse("We couldn’t confirm the cancellation. Check your connection and appointment details before trying again."),
      );
      if (!r.ok) {
        if ("code" in r && r.code === "policy_changed") {
          setAcknowledged(false);
          setError(r.error);
          router.refresh();
          return;
        }
        setError(r.error);
        return;
      }
      setNotificationUnconfirmed(r.notification === "unconfirmed");
      setDone("cancelled");
    });
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-8">
      <fieldset disabled={pending} className="contents">
      <section className="flex flex-col gap-5">
        <div className="flex flex-col gap-1">
          <h2
            className="font-[var(--font-fraunces)] text-[20px] font-bold leading-tight"
            style={{ letterSpacing: "-0.02em" }}
          >
            Reason for cancelling{" "}
            <span
              className="text-[13px] font-normal italic"
              style={{ color: "#6B6B6B" }}
            >
              optional
            </span>
          </h2>
          <p className="text-[14px] leading-relaxed text-[#6B6B6B]">
            This helps the studio understand what happened.
          </p>
        </div>

        <label className="flex flex-col gap-2">
          <span
            className="text-[13px] font-medium"
            style={{ color: "#6B6B6B" }}
          >
            Select a reason{" "}
            <span className="lowercase italic">optional</span>
          </span>
          <select
            ref={earlyReason}
            value={reason}
            onChange={(e) =>
              setReason(
                e.target.value === ""
                  ? ""
                  : (e.target.value as CancellationReasonValue),
              )
            }
            className={FIELD}
          >
            <option value="">Select a reason</option>
            {CANCELLATION_REASONS.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>

        <CancellationNudge
          reason={reason}
          freeConsultationWaitlistOnly={freeConsultationWaitlistOnly}
          rescheduleEnabled={rescheduleEnabled}
          rescheduleHref={rescheduleHref}
        />

        <label className="flex flex-col gap-2">
          <span
            className="text-[13px] font-medium"
            style={{ color: "#6B6B6B" }}
          >
            Anything else you want the studio to know?{" "}
            <span className="lowercase italic">optional</span>
          </span>
          <textarea
            ref={earlyNote}
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={CANCELLATION_NOTE_MAX_LENGTH}
            className={cx(FIELD, "resize-none")}
          />
          <span
            className="text-[12px] italic"
            style={{ color: "#6B6B6B" }}
          >
            {note.length}/{CANCELLATION_NOTE_MAX_LENGTH}
          </span>
        </label>

        <OnlyOnceStarted>
        <label
          className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-[15px] leading-[1.5]"
          style={{ color: "#0A0A0A" }}
        >
          <input
            type="checkbox"
            autoComplete="off"
            checked={followUpAllowed}
            onChange={(e) => setFollowUpAllowed(e.target.checked)}
            className="mt-0.5 size-5 flex-none accent-[#0A0A0A]"
          />
          <span>The studio may contact me about this cancellation.</span>
        </label>
        </OnlyOnceStarted>
      </section>

      {requiresAcknowledgement && (
        <OnlyOnceStarted>
        <label
          className="flex min-h-11 cursor-pointer items-start gap-3 py-2 text-[15px] leading-[1.5]"
          style={{ color: "#0A0A0A" }}
        >
          <input
            type="checkbox"
            autoComplete="off"
            checked={acknowledged}
            onChange={(e) => setAcknowledged(e.target.checked)}
            className="mt-0.5 size-5 flex-none accent-[#0A0A0A]"
          />
          <span>
            I have reviewed and understand the cancellation and no-show
            policies.
          </span>
        </label>
        </OnlyOnceStarted>
      )}

      <div className="flex flex-wrap items-center gap-4">
        <button
          type="submit"
          disabled={pending || (requiresAcknowledgement && !acknowledged)}
          aria-busy={pending || undefined}
          className={CLIENT_PRIMARY}
        >
          {pending ? "Cancelling…" : "Cancel appointment"}
        </button>
        {error && <span role="alert" className="text-sm text-danger-fg">{error}</span>}
      </div>
      </fieldset>
    </form>
  );
}

export function CancellationNudge({
  reason,
  freeConsultationWaitlistOnly,
  rescheduleEnabled,
  rescheduleHref,
}: {
  reason: string;
  freeConsultationWaitlistOnly: boolean;
  rescheduleEnabled: boolean;
  rescheduleHref: string;
}) {
  const triggered =
    reason !== "" &&
    RESCHEDULE_NUDGE_REASONS.has(reason as CancellationReasonValue);
  if (!triggered) return null;

  if (freeConsultationWaitlistOnly) {
    return (
      <div
        className={cx("flex flex-col gap-3", CLIENT_PANEL)}
      >
        <h3
          className="font-[var(--font-fraunces)] text-[16px] font-bold leading-tight"
          style={{ letterSpacing: "-0.01em" }}
        >
          This consultation can&rsquo;t be moved to another time
        </h3>
        <p className="text-[14px] leading-relaxed text-[#0A0A0A]">
          Free consultations can&rsquo;t be rescheduled. If you cancel, you can
          join the waitlist for the next available consultation.
        </p>
      </div>
    );
  }

  if (!rescheduleEnabled) return null;

  return (
    <div
      className={cx("flex flex-col gap-3", CLIENT_PANEL)}
    >
      <h3
        className="font-[var(--font-fraunces)] text-[16px] font-bold leading-tight"
        style={{ letterSpacing: "-0.01em" }}
      >
        Would another time work better?
      </h3>
      <p className="text-[14px] leading-relaxed text-[#0A0A0A]">
        You can reschedule this appointment instead of cancelling.
      </p>
      <div className="flex flex-wrap items-center gap-3 pt-1">
        <a
          href={rescheduleHref}
          className={CLIENT_SECONDARY}
        >
          Reschedule instead
        </a>
        <span className="text-[13px] text-[#6B6B6B]">
          or continue cancelling below
        </span>
      </div>
    </div>
  );
}

export function CancelledSuccess({
  waitlistBookingSlug,
  portalHref,
  notificationUnconfirmed = false,
}: {
  waitlistBookingSlug: string | null;
  portalHref: string | null;
  notificationUnconfirmed?: boolean;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className={cx("flex flex-col gap-4", CLIENT_PANEL)}>
      <DoneMark />
      <h2
        ref={heading}
        tabIndex={-1}
        className="scroll-mt-24 outline-hidden font-[var(--font-fraunces)] text-[24px] font-bold leading-tight"
        style={{ letterSpacing: "-0.02em" }}
      >
        Your appointment is cancelled.
      </h2>
      <p role="status" className="text-[16px] leading-relaxed text-[#0A0A0A]">
        {notificationUnconfirmed
          ? "We could not confirm the studio's email notification. Your appointment is still cancelled. Contact the studio if you need assistance."
          : "You do not need to cancel again."}
      </p>
      {waitlistBookingSlug ? (
        <>
          <p className="text-[16px] leading-relaxed text-[#0A0A0A]">
            To request another free consultation, join the waitlist.
          </p>
          <a
            href={`/book/${encodeURIComponent(waitlistBookingSlug)}`}
            className={cx("self-start", CLIENT_PRIMARY)}
          >
            Join the waitlist
          </a>
        </>
      ) : portalHref ? (
        <a
          href={portalHref}
          className={cx("self-start", CLIENT_SECONDARY)}
        >
          Back to client portal
        </a>
      ) : null}
    </div>
  );
}
