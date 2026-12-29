"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import {
  PLATFORM_FEE_ACCEPT_LABEL, PLATFORM_FEE_CHECK_FAILED, PLATFORM_FEE_HEADING, PLATFORM_FEE_NOT_OPEN_HEADING, PLATFORM_FEE_NOT_OPEN_POINTS, PLATFORM_FEE_POINTS, PLATFORM_FEE_STARTS_NOW, PLATFORM_FEE_STATEMENT, PLATFORM_FEE_TERMS_LINK, PLATFORM_FEE_WORDING_VERSION, platformFeeNotOnYet, platformFeeSummary,
} from "@/lib/billing/platform-fee-copy";
import { acceptPlatformFeeAction } from "./platform-fee-actions";

export type PlatformFeeCardState =
  | { kind: "not_open" }
  | ({ currency: "usd" | "cad"; required: boolean } & ({ kind: "unreadable" } | { kind: "needs_acceptance"; startsNow: boolean } | { kind: "accepted"; acceptedOn: string; enabled: boolean }));

const CARD = "flex flex-col gap-3 rounded-lg border border-neutral-200 p-5 text-sm dark:border-neutral-800";
const POINTS = "flex list-disc flex-col gap-1 pl-5 text-neutral-600 dark:text-neutral-400";

export function PlatformFeeCard({ state }: { state: PlatformFeeCardState }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function onAccept(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const result = await acceptPlatformFeeAction(form).catch(() => ({ ok: false as const, error: "Your answer could not be saved. Check your connection and try again." }));
      if (!result.ok) setError(result.error);
      else router.refresh();
    });
  }

  if (state.kind === "not_open") {
    return (
      <section aria-labelledby="platform-fee-heading" className={CARD}>
        <h3 id="platform-fee-heading" className="text-base font-medium">{PLATFORM_FEE_NOT_OPEN_HEADING}</h3>
        <ul className={POINTS}>{PLATFORM_FEE_NOT_OPEN_POINTS.map((point) => <li key={point}>{point}</li>)}</ul>
      </section>
    );
  }

  return (
    <section aria-labelledby="platform-fee-heading" className={CARD}>
      <h3 id="platform-fee-heading" className="text-base font-medium">{PLATFORM_FEE_HEADING}</h3>
      <p>{platformFeeSummary(state.currency)}</p>
      <ul className={POINTS}>
        {PLATFORM_FEE_POINTS.map((point) => <li key={point}>{point}</li>)}
      </ul>
      <p><Link href="/terms#payment-processing" className="underline underline-offset-2">{PLATFORM_FEE_TERMS_LINK}</Link></p>
      {state.kind === "unreadable" ? <p role="status">{PLATFORM_FEE_CHECK_FAILED}</p> : null}
      {state.kind === "accepted" ? (
        <p role="status">Accepted on {state.acceptedOn}.{state.enabled ? "" : ` ${platformFeeNotOnYet(state.required)}`}</p>
      ) : null}
      {state.kind === "needs_acceptance" ? (
        <form onSubmit={onAccept} className="flex flex-col items-start gap-3">
          <input type="hidden" name="wording" value={PLATFORM_FEE_WORDING_VERSION} />
          <label className="flex min-h-11 items-start gap-3">
            <input type="checkbox" name="agreed" required className="mt-0.5 h-5 w-5 shrink-0" />
            <span>{PLATFORM_FEE_STATEMENT}</span>
          </label>
          {state.startsNow ? <p>{PLATFORM_FEE_STARTS_NOW}</p> : null}
          <Button type="submit" variant="primary" pending={pending}>{PLATFORM_FEE_ACCEPT_LABEL}</Button>
        </form>
      ) : null}
      {error ? <p role="alert" className="text-red-700">{error}</p> : null}
    </section>
  );
}
