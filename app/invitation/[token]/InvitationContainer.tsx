"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";

import { InvitationScreen } from "@/app/features/waitlist-invitation/InvitationScreen";
import type { InvitationViewState } from "@/lib/waitlist/invitation-offer";
import {
  bookInvitationSlotAction,
  declineInvitationAction,
  loadInvitationAction,
  timesDontWorkAction,
  noTimesWorkAction,
  noLongerNeedAction,
  requestInvitationProofAction,
  submitInvitationProofAction,
} from "./actions";

export const REFRESH_MIN_INTERVAL_MS = 30_000;
export const REFRESH_TIMEOUT_MS = 15_000;

export function InvitationContainer({
  token,
  initial,
  timesFeedback = false,
  declineAnswers = false,
}: {
  token: string;
  initial: InvitationViewState;
  timesFeedback?: boolean;
  declineAnswers?: boolean;
}) {
  const [state, setState] = useState<InvitationViewState>(initial);
  const [selectedSlotStart, setSelectedSlotStart] = useState<string | null>(null);
  const [typedPhone, setTypedPhone] = useState("");
  const [pending, startTransition] = useTransition();
  const epoch = useRef(0);
  const proofRequest = useRef<string | null>(null);

  const applyState = useCallback((next: InvitationViewState) => {
    setState(next);
    setSelectedSlotStart((current) => {
      if (current === null) return null;
      if (next.kind !== "offer") return null;
      const stillOffered = next.days.some((d) =>
        d.slots.some((s) => s.start === current),
      );
      return stillOffered ? current : null;
    });
  }, []);

  const run = useCallback(
    (op: () => Promise<InvitationViewState>) => {
      epoch.current += 1;
      startTransition(async () => {
        try {
          applyState(await op());
        } catch {
          setState({ kind: "error", retryable: true });
          setSelectedSlotStart(null);
        }
      });
    },
    [applyState],
  );

  const latest = useRef({ kind: state.kind, pending });
  latest.current = { kind: state.kind, pending };
  const lastRefreshAt = useRef(0);
  const readInFlight = useRef(false);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (latest.current.kind !== "offer" || latest.current.pending) return;
      if (readInFlight.current) return;
      if (Date.now() - lastRefreshAt.current < REFRESH_MIN_INTERVAL_MS) return;
      readInFlight.current = true;
      const began = epoch.current;
      void (async () => {
        try {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const next = await Promise.race([
            loadInvitationAction(token),
            new Promise<null>((resolve) => {
              timer = setTimeout(() => resolve(null), REFRESH_TIMEOUT_MS);
            }),
          ]).finally(() => clearTimeout(timer));
          if (next === null || next.kind === "error") return;
          lastRefreshAt.current = Date.now();
          if (epoch.current !== began) return;
          if (latest.current.pending || latest.current.kind !== "offer") return;
          applyState(next);
        } catch {
        } finally {
          readInFlight.current = false;
        }
      })();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [applyState, token]);

  const proofContext =
    state.kind === "proof" &&
    (state.stage.kind === "sent" ||
      state.stage.kind === "verifying" ||
      state.stage.kind === "failed")
      ? { maskedContact: state.stage.maskedContact, expiresAt: state.stage.expiresAt }
      : state.kind === "proof" && state.stage.kind === "requested"
        ? { maskedContact: "your email address", expiresAt: state.stage.expiresAt }
        : { maskedContact: "", expiresAt: "" };

  return (
    <InvitationScreen
      state={state}
      selectedSlotStart={selectedSlotStart}
      typedPhone={typedPhone}
      onTypedPhoneChange={setTypedPhone}
      pending={pending}
      onSelectSlot={(slot) => setSelectedSlotStart(slot.start)}
      onRetry={() => run(() => loadInvitationAction(token))}
      onRequestCode={() => {
        if (proofRequest.current) return;
        const requestId = crypto.randomUUID();
        proofRequest.current = requestId;
        run(async () => {
          try {
            return await requestInvitationProofAction(token, requestId);
          } finally {
            proofRequest.current = null;
          }
        });
      }}
      onSubmitCode={(code: string) =>
        run(() => submitInvitationProofAction(token, code, proofContext))
      }
      onBook={() => {
        if (!selectedSlotStart) return;
        run(() => bookInvitationSlotAction(token, selectedSlotStart, typedPhone));
      }}
      onDecline={() => run(() => declineInvitationAction(token))}
      onNoTimesWork={
        declineAnswers
          ? (a: { why: string; better: string }) => run(() => noTimesWorkAction(token, a.why, a.better))
          : undefined
      }
      onNoLongerNeed={declineAnswers ? () => run(() => noLongerNeedAction(token)) : undefined}
      onTimesDontWork={
        timesFeedback ? (note: string) => run(() => timesDontWorkAction(token, note)) : undefined
      }
    />
  );
}
