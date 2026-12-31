"use client";

import { lostResponse } from "@/lib/actions/action-result";
import { SuccessCheck } from "@/components/ui/success-check";
import { useState } from "react";
import { useSubmissionTransition } from "@/components/use-submission-transition";
import { useEarlyAnswer } from "@/lib/forms/early-answers";
import { createPortalMessageReplyAction } from "./portal-message-actions";
import { usePageRefreshAfterAction } from "./use-page-refresh-after-action";

const REPLY_BODY_MAX = 5000;
const NOT_MONITORED_COPY =
  "Replies are reviewed by the studio, but this is not monitored in real time. For urgent appointment changes, use Manage, Cancel, or Reschedule, or contact the studio directly.";

export function PortalReplyForm({
  messageId,
  studioName,
  replyCount,
}: {
  messageId: string;
  studioName: string;
  replyCount: number;
}) {
  const [body, setBody] = useState("");
  const earlyBody = useEarlyAnswer<HTMLTextAreaElement>((box) => setBody(box.value));
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [pending, startTransition] = useSubmissionTransition();
  const { requestPageRefresh, pageUpdateStale } = usePageRefreshAfterAction(replyCount, pending);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError(null);
    setSuccess(null);
    const trimmed = body.trim();
    if (trimmed.length === 0) {
      setError("Reply text is required.");
      return;
    }
    if (trimmed.length > REPLY_BODY_MAX) {
      setError(`Reply must be ${REPLY_BODY_MAX} characters or fewer.`);
      return;
    }
    const fd = new FormData();
    fd.set("message_id", messageId);
    fd.set("body", trimmed);
    startTransition(async () => {
      const r = await createPortalMessageReplyAction(fd).catch(
        lostResponse("We couldn’t confirm your reply was sent. Check your connection and messages before sending again."),
      );
      if (!r.ok) {
        setError(r.error);
        return;
      }
      setBody("");
      setSuccess("Reply sent.");
      requestPageRefresh();
    });
  }

  return (
    <form
      onSubmit={submit}
      className="flex flex-col gap-2 border-t pt-3"
      style={{ borderColor: "#E5E2D9" }}
    >
      <label className="flex flex-col gap-1.5">
        <span
          className="text-[13px] font-medium"
          style={{ color: "#6B6B6B" }}
        >
          Reply to {studioName}
        </span>
        <textarea
          ref={earlyBody}
          readOnly={pending}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          maxLength={REPLY_BODY_MAX}
          placeholder="Type your reply"
          aria-label={`Reply to ${studioName}`}
          className="w-full rounded-xl border border-[#cfd0c8] bg-white px-4 py-3 text-[15px] focus-visible:border-[#171914] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#171914]"
        />
        <span
          className="text-[11px] tabular-nums"
          style={{ color: "#6B6B6B" }}
        >
          {body.length} / {REPLY_BODY_MAX}
        </span>
      </label>

      <p
        className="text-[12px] leading-relaxed"
        style={{ color: "#6B6B6B" }}
      >
        {NOT_MONITORED_COPY}
      </p>

      {error && (
        <p
          className="text-[13px]"
          style={{ color: "#A03030" }}
          role="alert"
        >
          {error}
        </p>
      )}
      {success && (
        <p
          className="flex items-center gap-2 text-[13px]"
          style={{ color: "#0A0A0A" }}
          role="status"
        >
          <SuccessCheck size="sm" className="text-success-fg" />
          {pageUpdateStale ? "Reply sent. Reload the page to see it in the conversation." : success}
        </p>
      )}

      <button
        type="submit"
        disabled={pending || body.trim().length === 0}
        className="self-start inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium disabled:opacity-50"
        style={{
          backgroundColor: "#0A0A0A",
          color: "#FAFAF7",
        }}
      >
        {pending ? "Sending..." : "Send reply"}
      </button>
    </form>
  );
}
