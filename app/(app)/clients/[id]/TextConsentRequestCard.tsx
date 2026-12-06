"use client";

import { useState, useTransition } from "react";
import { requestSmsConsentAction } from "./sms-consent-request-actions";

// HON-93: shown only while a client's texts are paused for want of a current agreement. The button REQUESTS: the client agrees (or not)
// on their own page; nothing here records consent.
const STATE_TEXT = {
  needs_renewed_consent: "Texts paused: this client agreed to an earlier texting wording and needs to agree to the current one.",
  needs_fresh_consent: "Texts paused: this client's earlier text consent has no recorded wording, so they need to agree again.",
} as const;

export function TextConsentRequestCard({
  clientId,
  state,
  clientHasEmail,
}: {
  clientId: string;
  state: keyof typeof STATE_TEXT | null;
  clientHasEmail: boolean;
}) {
  const [result, setResult] = useState<{ ok: boolean; error?: string } | null>(null);
  const [pending, start] = useTransition();
  if (!state) return null;
  return (
    <section id="text-consent" data-testid="text-consent-request" className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
      <p className="font-medium">{STATE_TEXT[state]}</p>
      <p className="mt-1 text-neutral-600 dark:text-neutral-400">Appointment messages go by email until the client agrees.</p>
      {result?.ok ? (
        <p className="mt-3">Request sent. Nothing changes until the client agrees on their own page.</p>
      ) : clientHasEmail ? (
        <form
          className="mt-3"
          action={(fd) => {
            fd.set("client_id", clientId);
            start(async () => setResult(await requestSmsConsentAction(fd)));
          }}
        >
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
