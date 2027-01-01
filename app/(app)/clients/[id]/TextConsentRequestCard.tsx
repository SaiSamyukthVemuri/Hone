"use client";

import { useActionState, useSyncExternalStore } from "react";
import { requestSmsConsentFormAction } from "./sms-consent-request-actions";

const STATE_TEXT = {
  needs_renewed_consent: "Texts paused: this client agreed to an earlier texting wording and needs to agree to the current one.",
  needs_fresh_consent: "This client needs to confirm appointment texts for the number on file.",
} as const;

function watchFragment(changed: () => void) {
  window.addEventListener("hashchange", changed);
  window.addEventListener("popstate", changed);
  return () => {
    window.removeEventListener("hashchange", changed);
    window.removeEventListener("popstate", changed);
  };
}

// Security: an agreement link must reveal no reason for a missing request.
function UnavailableRequest() {
  const targeted = useSyncExternalStore(watchFragment, () => window.location.hash === "#text-consent", () => false);
  if (!targeted) return null;
  return (
    <p id="text-consent" data-testid="text-consent-unavailable" role="status" tabIndex={-1}
      ref={focusMessage} className="scroll-mt-24 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
      A request for appointment text consent isn’t available here. Check email settings separately.
    </p>
  );
}

function focusMessage(message: HTMLParagraphElement | null) {
  message?.focus();
}

export function TextConsentRequestCard({
  clientId,
  state,
  clientHasEmail,
}: {
  clientId: string;
  state: keyof typeof STATE_TEXT | null;
  clientHasEmail: boolean;
}) {
  const [result, formAction, pending] = useActionState(requestSmsConsentFormAction, null);
  if (!state) return <UnavailableRequest />;
  return (
    <section id="text-consent" data-testid="text-consent-request" className="rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
      <p className="font-medium">{STATE_TEXT[state]}</p>
      <p className="mt-1 text-neutral-600 dark:text-neutral-400">Text consent doesn’t change email settings.</p>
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
