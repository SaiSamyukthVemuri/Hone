"use client";

import { useState, useTransition } from "react";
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
  const [pending, startTransition] = useTransition();
  const { requestPageRefresh, pageUpdateStale } = usePageRefreshAfterAction(replyCount, pending);

  function submit(e: React.FormEvent) {
    e.preventDefault();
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
      const r = await createPortalMessageReplyAction(fd);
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
          className="text-[11px] font-medium uppercase"
          style={{ letterSpacing: "0.18em", color: "#6B6B6B" }}
        >
          Reply to {studioName}
        </span>
        <textarea
          ref={earlyBody}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={4}
          maxLength={REPLY_BODY_MAX}
          placeholder="Type your reply"
          aria-label={`Reply to ${studioName}`}
          className="w-full bg-transparent px-3 py-2 text-[14px] outline-none"
          style={{ border: "1px solid #E5E2D9", backgroundColor: "#FFFFFF" }}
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
          className="text-[13px]"
          style={{ color: "#0A0A0A" }}
          role="status"
        >
          {pageUpdateStale ? "Reply sent. Reload the page to see it in the conversation." : success}
        </p>
      )}

      <button
        type="submit"
        disabled={pending || body.trim().length === 0}
        className="self-start px-5 py-2 text-[12px] font-medium uppercase disabled:opacity-50"
        style={{
          backgroundColor: "#0A0A0A",
          color: "#FAFAF7",
          letterSpacing: "0.1em",
        }}
      >
        {pending ? "Sending..." : "Send reply"}
      </button>
    </form>
  );
}
