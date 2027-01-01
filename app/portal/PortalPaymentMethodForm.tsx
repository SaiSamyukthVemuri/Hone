"use client";

import { absorbUnconfirmedResponse } from "@/lib/reliability/server-action-transport";
import { SuccessCheck } from "@/components/ui/success-check";
import { useEffect, useMemo, useRef, useState } from "react";
import { TEST_MODE_CARD_NOTE } from "@/lib/payments/portal-card-copy";
import { PORTAL_PAGE_CHANGED } from "@/lib/portal/page-changed";
import { Elements, PaymentElement, useElements, useStripe } from "@stripe/react-stripe-js";
import { loadStripe, type Stripe as StripeJs } from "@stripe/stripe-js";
import { PortalPageReload } from "./PortalPageReload";
import {
  confirmCardPersistedAction,
  createCardSetupIntentAction,
} from "./payment-method-actions";
import {
  CONFIRM_MAX_ATTEMPTS,
  pollForCardPersistence,
} from "@/lib/payments/card-finalization";
import { usePageRefreshAfterAction } from "./use-page-refresh-after-action";

type Mode = "add" | "replace";

type StartState =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "ready"; clientSecret: string; stripeAccountId: string; setupIntentId: string }
  | { kind: "error"; message: string | null };

const COPY: Record<
  Mode,
  {
    idleButton: string;
    saveButton: string;
    saveButtonPending: string;
    submittedHeadline: string;
    successHeadline: string;
    stillFinalizingHeadline: string;
    rejectedHeadline: string;
    introCopy: string | null;
    startingHeadline: string;
    startErrorMessage: string;
  }
> = {
  add: {
    idleButton: "Add card on file",
    saveButton: "Save card on file",
    saveButtonPending: "Saving...",
    submittedHeadline: "Card submitted. Finalizing with Hone...",
    successHeadline: "Card saved.",
    stillFinalizingHeadline:
      "Your card was accepted, but we have not confirmed it yet. Do not enter it again. Check status again below, or contact the studio if it does not confirm.",
    rejectedHeadline:
      "Your card was accepted by our payment provider, but we could not attach it to your file. Please contact the studio. do not re-enter your card.",
    introCopy: null,
    startingHeadline: "Preparing secure card form...",
    startErrorMessage:
      "We could not open the secure card form. Please try again.",
  },
  replace: {
    idleButton: "Replace card",
    saveButton: "Save new card",
    saveButtonPending: "Saving...",
    submittedHeadline: "New card submitted. Finalizing with Hone...",
    successHeadline: "Card updated. Your new card is now on file.",
    stillFinalizingHeadline:
      "Your new card was accepted, but we have not confirmed it yet. Your existing card stays on file and remains the card we will use until the new one is confirmed. Do not enter it again. Check status again below, or contact the studio.",
    rejectedHeadline:
      "Your new card was accepted by our payment provider, but we could not attach it to your file. Your previous card is unchanged. Please contact the studio. do not re-enter your card.",
    introCopy:
      `Your current card will be replaced after the new card is saved. ${TEST_MODE_CARD_NOTE}`,
    startingHeadline: "Preparing secure card form...",
    startErrorMessage:
      "We could not open the secure card form. Please try again.",
  },
};

export function PortalPaymentMethodForm({
  publishableKey,
  mode = "add",
  autoStart = false,
  onCancel,
  livemode = false,
  studioName = "",
  pageOwner,
  cardId = null,
}: {
  publishableKey: string;
  pageOwner: string;
  cardId?: string | null;
  mode?: Mode;
  livemode?: boolean;
  studioName?: string;
  autoStart?: boolean;
  onCancel?: () => void;
}) {
  const [start, setStart] = useState<StartState>({ kind: "idle" });
  const copy = COPY[mode];
  const studio = studioName.trim() || "the studio";
  const introCopy =
    copy.introCopy == null
      ? null
      : livemode
        ? `Saving a new card will replace the current card on file for ${studio}. By saving this new card, you authorize ${studio} to charge it for amounts you have agreed to pay under ${studio}'s booking, cancellation, no-show, and payment policies, including approved appointment charges, no-show fees, late-cancellation fees, or other disclosed and authorized fees.`
        : copy.introCopy;

  const opening = useRef(false);
  function onClickAddCard() {
    if (opening.current) return;
    opening.current = true;
    setStart({ kind: "starting" });
    void (async () => {
      const r = await createCardSetupIntentAction(pageOwner).catch(absorbUnconfirmedResponse);
      opening.current = false;
      if (!r || !r.ok) {
        setStart({ kind: "error", message: r?.error ?? null });
        return;
      }
      setStart({
        kind: "ready",
        clientSecret: r.clientSecret,
        stripeAccountId: r.stripeAccountId,
        setupIntentId: r.setupIntentId,
      });
    })();
  }

  const autoStartedRef = useRef(false);
  useEffect(() => {
    if (!autoStart) return;
    if (autoStartedRef.current) return;
    if (start.kind !== "idle") return;
    autoStartedRef.current = true;
    onClickAddCard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart]);

  if (start.kind === "idle") {
    if (autoStart) {
      return (
        <div className="flex flex-col gap-3">
          {introCopy && (
            <p
              className="text-[13px] leading-[1.5]"
              style={{ color: "#6B6B6B" }}
            >
              {introCopy}
            </p>
          )}
          <p className="text-[14px]" style={{ color: "#6B6B6B" }}>
            {copy.startingHeadline}
          </p>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="self-start text-[13px] underline"
              style={{ color: "#0A0A0A" }}
            >
              Cancel
            </button>
          )}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-3">
        {introCopy && (
          <p
            className="text-[13px] leading-[1.5]"
            style={{ color: "#6B6B6B" }}
          >
            {introCopy}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={onClickAddCard}
            className="self-start inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium"
            style={{
              backgroundColor: "#0A0A0A",
              color: "#FAFAF7",
            }}
          >
            {copy.idleButton}
          </button>
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="self-start text-[13px] underline"
              style={{ color: "#0A0A0A" }}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    );
  }

  if (start.kind === "starting") {
    return (
      <div className="flex flex-col gap-3">
        {introCopy && (
          <p
            className="text-[13px] leading-[1.5]"
            style={{ color: "#6B6B6B" }}
          >
            {introCopy}
          </p>
        )}
        <p className="text-[14px]" style={{ color: "#6B6B6B" }}>
          {copy.startingHeadline}
        </p>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="self-start text-[13px] underline"
            style={{ color: "#0A0A0A" }}
          >
            Cancel
          </button>
        )}
      </div>
    );
  }

  if (start.kind === "error") {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[13px]" style={{ color: "#A03030" }} role="alert">
          {start.message || copy.startErrorMessage}
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <PortalPageReload error={start.message} />
          {start.message !== PORTAL_PAGE_CHANGED && <button
            type="button"
            onClick={onClickAddCard}
            className="self-start text-[13px] underline"
            style={{ color: "#0A0A0A" }}
          >
            Try again
          </button>}
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="self-start text-[13px] underline"
              style={{ color: "#0A0A0A" }}
            >
              Cancel
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <StripeElementsBoundary
      publishableKey={publishableKey}
      stripeAccountId={start.stripeAccountId}
      clientSecret={start.clientSecret}
      setupIntentId={start.setupIntentId}
      pageOwner={pageOwner}
      cardId={cardId}
      copy={copy}
      introCopy={introCopy}
      onCancel={onCancel}
    />
  );
}

function StripeElementsBoundary({
  publishableKey,
  stripeAccountId,
  clientSecret,
  setupIntentId,
  pageOwner,
  cardId,
  copy,
  introCopy,
  onCancel,
}: {
  pageOwner: string;
  cardId: string | null;
  publishableKey: string;
  stripeAccountId: string;
  clientSecret: string;
  setupIntentId: string;
  copy: (typeof COPY)[Mode];
  introCopy: string | null;
  onCancel?: () => void;
}) {
  const stripePromise = useMemo<Promise<StripeJs | null>>(
    () => loadStripe(publishableKey, { stripeAccount: stripeAccountId }),
    [publishableKey, stripeAccountId],
  );

  return (
    <Elements
      stripe={stripePromise}
      options={{ clientSecret, appearance: { theme: "stripe" } }}
    >
      <PaymentForm
        copy={copy}
        introCopy={introCopy}
        onCancel={onCancel}
        setupIntentId={setupIntentId}
        pageOwner={pageOwner}
        cardId={cardId}
      />
    </Elements>
  );
}

type SubmitPhase =
  | "idle"
  | "submitting"
  | "finalizing"
  | "saved"
  | "notConfirmed"
  | "rechecking"
  | "rejected"
  | "pageChanged";

function PaymentForm({
  copy,
  introCopy,
  onCancel,
  setupIntentId,
  pageOwner,
  cardId,
}: {
  pageOwner: string;
  cardId: string | null;
  copy: (typeof COPY)[Mode];
  introCopy: string | null;
  onCancel?: () => void;
  setupIntentId: string;
}) {
  const stripe = useStripe();
  const elements = useElements();
  const { requestPageRefresh, pageUpdateStale } = usePageRefreshAfterAction(cardId, false);
  const [phase, setPhase] = useState<SubmitPhase>("idle");
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);
  const confirming = useRef(false);
  const checking = useRef(false);
  const pageChanged = useRef(false);
  const submitting = phase === "submitting" || phase === "finalizing";

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!stripe || !elements || phase !== "idle" || confirming.current) return;
    confirming.current = true;
    setPhase("submitting");
    setError(null);
    // Security: no card reaches Stripe unless this browser is still signed in as the page's client.
    const current = await confirmForThisPage(setupIntentId).catch(() => null);
    if (cancelled.current) return;
    if (!current?.ok || !["saved", "rejected", "pending"].includes(current.state)) {
      confirming.current = false;
      setError(current && !current.ok ? current.error : "We could not check your sign-in. Please try again.");
      setPhase(pageChanged.current ? "pageChanged" : "idle");
      return;
    }
    if (current.state === "saved") {
      setPhase("saved");
      requestPageRefresh();
      return;
    }
    if (current.state !== "pending") {
      setPhase("rejected");
      return;
    }
    const result = await stripe.confirmSetup({
      elements,
      redirect: "if_required",
      confirmParams: {
        return_url: `${window.location.origin}/portal`,
      },
    }).catch(absorbUnconfirmedResponse);
    if (cancelled.current) return;
    if (!result || result.error?.type === "api_connection_error") {
      setError("We couldn’t confirm whether your card was submitted. Do not enter it again. Check the status or contact the studio.");
      setPhase("notConfirmed");
      return;
    }
    if (result.error) {
      setError(result.error.type === "validation_error" || result.error.type === "card_error"
        ? "Check your card details or use another card."
        : "We couldn’t save your card. Please contact the studio.");
      confirming.current = false;
      setPhase("idle");
      return;
    }

    setPhase("finalizing");
    const settled = await pollForPersistence();
    if (!cancelled.current && settled === "pending") setPhase("notConfirmed");
  }

  async function confirmForThisPage(id: string) {
    const result = await confirmCardPersistedAction(id, pageOwner);
    pageChanged.current = !result.ok && result.error === PORTAL_PAGE_CHANGED;
    return result;
  }

  async function pollForPersistence(
    attempts: number = CONFIRM_MAX_ATTEMPTS,
  ): Promise<"saved" | "rejected" | "pending" | "pageChanged"> {
    const result = await pollForCardPersistence({
      setupIntentId,
      confirm: confirmForThisPage,
      attempts,
      isCancelled: () => cancelled.current || pageChanged.current,
    }).catch(absorbUnconfirmedResponse);
    if (cancelled.current) return "pending";
    if (pageChanged.current) {
      setPhase("pageChanged");
      return "pageChanged";
    }
    if (!result) return "pending";
    const { outcome } = result;
    if (outcome === "saved") {
      setPhase("saved");
      requestPageRefresh();
      return "saved";
    }
    if (outcome === "rejected") {
      setPhase("rejected");
      return "rejected";
    }
    return "pending";
  }

  async function onCheckAgain() {
    if (checking.current || phase !== "notConfirmed") return;
    checking.current = true;
    setPhase("rechecking");
    const settled = await pollForPersistence(3);
    checking.current = false;
    if (!cancelled.current && settled === "pending") setPhase("notConfirmed");
  }

  if (phase === "saved") {
    return (
      <p className="flex items-center gap-2 text-[14px] font-medium text-success-fg" role="status">
        <SuccessCheck />
        {copy.successHeadline}{pageUpdateStale && " Reload the page to see it."}
      </p>
    );
  }

  if (phase === "notConfirmed" || phase === "rechecking") {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[14px]" style={{ color: "#0A0A0A" }} role="status">
          {error ?? copy.stillFinalizingHeadline}
        </p>
        <button
          type="button"
          onClick={onCheckAgain}
          disabled={phase === "rechecking"}
          className="self-start inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium disabled:opacity-50"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
          }}
        >
          {phase === "rechecking" ? "Checking..." : "Check status again"}
        </button>
      </div>
    );
  }

  if (phase === "pageChanged") {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[14px]" style={{ color: "#A03030" }} role="alert">
          {PORTAL_PAGE_CHANGED}
        </p>
        <PortalPageReload error={PORTAL_PAGE_CHANGED} />
      </div>
    );
  }

  if (phase === "rejected") {
    return (
      <p className="text-[14px]" style={{ color: "#A03030" }} role="alert">
        {copy.rejectedHeadline}
      </p>
    );
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-3">
      {introCopy && (
        <p
          className="text-[13px] leading-[1.5]"
          style={{ color: "#6B6B6B" }}
        >
          {introCopy}
        </p>
      )}
      <PaymentElement options={{ layout: "tabs" }} />
      {error && (
        <p className="text-[13px]" style={{ color: "#A03030" }} role="alert">
          {error}
        </p>
      )}
      <PortalPageReload error={error} />
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={!stripe || !elements || submitting}
          className="self-start inline-flex min-h-11 items-center justify-center rounded-full px-5 py-2 text-[14px] font-medium disabled:opacity-50"
          style={{
            backgroundColor: "#0A0A0A",
            color: "#FAFAF7",
          }}
        >
          {phase === "finalizing"
            ? copy.submittedHeadline
            : submitting
              ? copy.saveButtonPending
              : copy.saveButton}
        </button>
        {onCancel && !submitting && (
          <button
            type="button"
            onClick={onCancel}
            className="self-start text-[13px] underline"
            style={{ color: "#0A0A0A" }}
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
