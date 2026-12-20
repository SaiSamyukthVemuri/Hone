export type CardConfirmState = "not_required" | "saved" | "rejected" | "pending";

export type CardConfirmResult =
  | { ok: true; state: "saved"; last4: string; brand: string }
  | { ok: true; state: "rejected" }
  | { ok: true; state: "pending" }
  | { ok: false; error: string };

export const CONFIRM_POLL_INTERVAL_MS = 1200;
export const CONFIRM_MAX_ATTEMPTS = 12;
export const CONFIRM_ATTEMPT_TIMEOUT_MS = 5_000;
export const CONFIRM_DEADLINE_MS = 20_000;

export type PollOptions = {
  setupIntentId: string;
  confirm: (setupIntentId: string) => Promise<CardConfirmResult | { ok: true; state: CardConfirmState }>;
  attempts?: number;
  intervalMs?: number;
  attemptTimeoutMs?: number;
  deadlineMs?: number;
  now?: () => number;
  setTimer?: (ms: number, fire: () => void) => () => void;
  isCancelled?: () => boolean;
};

export type PollOutcome = {
  outcome: CardConfirmState;
  attemptsMade: number;
  deadlineReached: boolean;
};

async function withTimeout<T>(
  work: Promise<T>,
  ms: number,
  setTimer: (ms: number, fire: () => void) => () => void,
): Promise<T | "timeout"> {
  let cancel: (() => void) | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<"timeout">((resolve) => {
        cancel = setTimer(ms, () => resolve("timeout"));
      }),
    ]);
  } finally {
    cancel?.();
  }
}

export async function pollForCardPersistence(opts: PollOptions): Promise<PollOutcome> {
  const {
    setupIntentId,
    confirm,
    attempts = CONFIRM_MAX_ATTEMPTS,
    intervalMs = CONFIRM_POLL_INTERVAL_MS,
    attemptTimeoutMs = CONFIRM_ATTEMPT_TIMEOUT_MS,
    deadlineMs = CONFIRM_DEADLINE_MS,
    now = () => Date.now(),
    setTimer = (ms: number, fire: () => void) => {
      const id = setTimeout(fire, ms);
      return () => clearTimeout(id);
    },
    isCancelled = () => false,
  } = opts;

  const deadline = now() + deadlineMs;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      setTimer(ms, resolve);
    });
  const remaining = () => Math.max(0, deadline - now());
  let attemptsMade = 0;

  for (let i = 0; i < attempts; i++) {
    if (isCancelled()) return { outcome: "pending", attemptsMade, deadlineReached: false };
    if (remaining() <= 0) {
      return { outcome: "pending", attemptsMade, deadlineReached: true };
    }

    attemptsMade++;
    const budget = Math.min(attemptTimeoutMs, remaining());
    const res = await withTimeout(confirm(setupIntentId), budget, setTimer);
    if (isCancelled()) return { outcome: "pending", attemptsMade, deadlineReached: false };

    if (res !== "timeout" && res.ok && res.state === "not_required") {
      return { outcome: "not_required", attemptsMade, deadlineReached: false };
    }
    if (res !== "timeout" && res.ok && res.state === "saved") {
      return { outcome: "saved", attemptsMade, deadlineReached: false };
    }
    if (res !== "timeout" && res.ok && res.state === "rejected") {
      return { outcome: "rejected", attemptsMade, deadlineReached: false };
    }

    const left = remaining();
    if (left <= 0) {
      return { outcome: "pending", attemptsMade, deadlineReached: true };
    }
    await sleep(Math.min(intervalMs, left));
  }

  return { outcome: "pending", attemptsMade, deadlineReached: remaining() <= 0 };
}
