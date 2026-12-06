"use client";

import { useActionState } from "react";
import { requestSmsConsentFormAction } from "./sms-consent-request-actions";

// HON-93: shown only while a client's texts are paused for want of a current agreement, or kept going only by the legacy-consent grace. The button REQUESTS: the client agrees (or not)
// on their own page; nothing here records consent.
const STATE_TEXT = {
  needs_renewed_consent: "Texts paused: this client agreed to an earlier texting wording and needs to agree to the current one.",
  needs_fresh_consent: "Texts paused: this client's earlier text consent has no recorded wording, so they need to agree again.",
} as const;

export function TextConsentRequestCard({
  clientId,
  state,
  clientHasEmail,
  graceUntilLabel = null,
}: {
  clientId: string;
  state: keyof typeof STATE_TEXT | null;
  clientHasEmail: boolean;
  /** The grace's last day, while the legacy-consent grace keeps this client's appointment texts going: texts are NOT paused through it. */
  graceUntilLabel?: string | null;
}) {
  // A server action attached directly to the form (tests/source-guards/form-actions-stay-server-actions.test.ts).
  const [result, formAction, pending] = useActionState(requestSmsConsentFormAction, null);
  if (!state) return null;
  return (
    <section id="text-consent" data-testid="text-consent-request" className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
      {graceUntilLabel ? (
        <>
          <p className="font-medium">Appointment texts continue through {graceUntilLabel} under this client&rsquo;s earlier consent.</p>
          <p className="mt-1 text-neutral-600 dark:text-neutral-400">After that, appointment messages go by email until the client agrees.</p>
        </>
      ) : (
        <>
          <p className="font-medium">{STATE_TEXT[state]}</p>
          <p className="mt-1 text-neutral-600 dark:text-neutral-400">Appointment messages go by email until the client agrees.</p>
        </>
      )}
      {result?.ok ? (
        <p className="mt-3">Request sent. Nothing changes until the client agrees on their own page.</p>
      ) : clientHasEmail ? (
        <form className="mt-3" action={formAction}>
          <input type="hidden" name="client_id" value={clientId} />
          <button type="submit" disabled={pending} className="rounded-md border border-neutral-300 px-3 py-1.5 font-medium disabled:opacity-60 dark:border-neutral-700">
            {pending ? "Sending…" : "Request text consent"}
          </button>
          {result && !result.ok && (
            <p role="alert" className="mt-2 text-red-700 dark:text-red-400">
              {result.error}
            </p>
          )}
        </form>
      ) : (
        <p className="mt-3">Add an email address to this client to send a request.</p>
      )}
    </section>
  );
}
