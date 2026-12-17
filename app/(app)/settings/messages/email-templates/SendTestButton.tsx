"use client";

import { useState, useTransition } from "react";
import { sendTestEmailAction, type SendTestResult } from "./actions";

const FAILURE_TEXT: Record<Exclude<SendTestResult, { ok: true }>["reason"], string> = {
  not_owner: "Only studio owners can send test emails.",
  invalid: "That preview could not be sent. Reload the page and try again.",
  test_sending_off: "Test emails are not set up on this site.",
  recipient_not_allowed: "Choose one of the approved test inboxes.",
  send_failed: "The test email could not be sent. Try again in a moment.",
};

export function SendTestButton(props: {
  templateKey: string;
  designKey: string;
  source: string;
  recipients: ReadonlyArray<string>;
  offReason: "production" | "not_configured" | null;
}) {
  const [index, setIndex] = useState(0);
  const [status, setStatus] = useState<string | null>(null);
  const [pending, start] = useTransition();

  if (props.recipients.length === 0) {
    return (
      <p className="text-sm text-neutral-500">
        {props.offReason === "production"
          ? "Test emails are turned off here. Use the preview above."
          : "Test emails are not set up on this site yet. Use the preview above."}
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <label className="text-sm" htmlFor="test-recipient">Send a test to</label>
      <select
        id="test-recipient"
        className="rounded-md border border-neutral-300 bg-transparent px-2 py-1.5 text-sm dark:border-neutral-700"
        value={index}
        onChange={(e) => setIndex(Number(e.target.value))}
      >
        {props.recipients.map((r, i) => (
          <option key={r + i} value={i}>{r}</option>
        ))}
      </select>
      <button
        type="button"
        disabled={pending}
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-white dark:text-neutral-900"
        onClick={() =>
          start(async () => {
            setStatus(null);
            const r = await sendTestEmailAction({ templateKey: props.templateKey, designKey: props.designKey, source: props.source, recipientIndex: index });
            setStatus(r.ok ? `Test email sent to ${r.sentTo}. It is marked TEST.` : FAILURE_TEXT[r.reason]);
          })
        }
      >
        {pending ? "Sending…" : "Send test email"}
      </button>
      {status && <p role="status" className="w-full text-sm text-neutral-600 dark:text-neutral-400">{status}</p>}
    </div>
  );
}
