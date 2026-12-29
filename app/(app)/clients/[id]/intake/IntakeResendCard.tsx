"use client";

import { useSubmissionId } from "@/components/use-submission-id";
import { copyText } from "@/lib/clipboard/copy-text";
import { formatStudioDate, formatStudioDateTime } from "@/lib/clients/last-visit";
import { useState, useTransition } from "react";
import type { IntakeLinkStatus } from "@/lib/intake/link-status";
import { getIntakeLinkAction, resendIntakeEmailAction } from "./actions";

type Props = {
  clientId: string;
  intakeId: string;
  clientHasEmail: boolean;
  linkMaybeExpired: boolean;
  status: IntakeLinkStatus;
  timeZone?: string;
};

function fmtDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}
function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function IntakeResendCard({
  clientId,
  intakeId,
  clientHasEmail,
  linkMaybeExpired,
  status,
  timeZone,
}: Props) {
  const sentAt = (iso: string) => (timeZone ? formatStudioDateTime(iso, timeZone) : fmtDateTime(iso));
  const expiresOn = (iso: string) => (timeZone ? formatStudioDate(iso, timeZone) : fmtDate(iso));
  const [link, setLink] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const beginResend = useSubmissionId();

  function resend() {
    const fd = new FormData();
    fd.set("client_id", clientId);
    fd.set("intake_id", intakeId);
    setError(null);
    setSent(false);
    const complete = beginResend(fd);
    startTransition(async () => {
      const res = await resendIntakeEmailAction(fd);
      if (!res.ok) {
        setError(res.error || "Could not send the intake link. Please try again.");
        return;
      }
      complete();
      setSent(true);
      setTimeout(() => setSent(false), 3000);
    });
  }

  function fetchLink() {
    const fd = new FormData();
    fd.set("client_id", clientId);
    fd.set("intake_id", intakeId);
    setError(null);
    startTransition(async () => {
      const res = await getIntakeLinkAction(fd);
      if (!res.ok) {
        setError("Could not generate the intake link. Please try again.");
        return;
      }
      setLink(res.intakeUrl);
    });
  }

  function copy() {
    if (!link) return;
    void copyText(link).then((ok) => {
      if (ok) {
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      } else setError("Copy failed. Select and copy the link manually.");
    });
  }

  return (
    <section className="rounded-lg border border-neutral-200 bg-white p-5 dark:border-neutral-800 dark:bg-neutral-950">
      <h2 className="text-sm font-medium uppercase tracking-wider text-neutral-500">
        Resend intake link
      </h2>

      {status.usingFallback && linkMaybeExpired && (
        <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
          The previous link may have expired. Resend a fresh link so the client
          can continue.
        </p>
      )}

      {!status.usingFallback && status.state === "expired" && (
        <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
          This intake link has likely expired. Send a fresh link.
        </p>
      )}
      {!status.usingFallback && status.state === "closeToExpiry" && (
        <p className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/30 dark:text-amber-100">
          This intake link expires soon. Send a fresh link so the client can
          continue.
        </p>
      )}

      {!status.usingFallback && (
        <div className="mt-3 space-y-0.5 text-sm text-neutral-600 dark:text-neutral-400">
          <p>
            {status.lastSentAt
              ? `Intake link emailed ${sentAt(status.lastSentAt)}`
              : "Not emailed yet: use Copy link to share it."}
            {status.sendCount >= 2 ? ` · sent ${status.sendCount} times` : ""}
          </p>
          {status.state !== "expired" && (
            <p>
              Current link expires {expiresOn(status.expiresAt)} ·{" "}
              {status.daysLeft} {status.daysLeft === 1 ? "day" : "days"} left
            </p>
          )}
          <p>Client has not submitted yet.</p>
        </div>
      )}

      <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">
        Sends the client a fresh secure link and keeps any answers they&apos;ve
        already saved. Links expire after 14 days.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={resend}
          disabled={isPending || !clientHasEmail}
          title={clientHasEmail ? undefined : "No email on file for this client"}
          className="rounded-md bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-800 disabled:opacity-50 dark:bg-white dark:text-neutral-900 dark:hover:bg-neutral-200"
        >
          {isPending ? "Sending…" : status.buttonLabel}
        </button>
        <button
          type="button"
          onClick={fetchLink}
          disabled={isPending}
          className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:hover:bg-neutral-900"
        >
          {link ? "Regenerate link" : "Copy link"}
        </button>
        {link && (
          <button
            type="button"
            onClick={copy}
            disabled={isPending}
            className="rounded-md border border-neutral-300 bg-white px-4 py-2 text-sm text-neutral-700 hover:bg-neutral-50 disabled:opacity-50 dark:border-neutral-700 dark:bg-neutral-950 dark:hover:bg-neutral-900"
          >
            {copied ? "Copied" : "Copy"}
          </button>
        )}
      </div>

      {!clientHasEmail && (
        <p className="mt-2 text-xs text-neutral-500">
          No email on file. Use Copy link to share it manually.
        </p>
      )}

      {link && (
        <p className="mt-2 break-all text-[11px] text-neutral-500">{link}</p>
      )}
      {sent && <p className="mt-2 text-xs text-emerald-700">Intake link sent.</p>}
      {error && (
        <p className="mt-2 text-xs text-red-700" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
