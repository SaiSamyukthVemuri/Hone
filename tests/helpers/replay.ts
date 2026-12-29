import { vi } from "vitest";

export function pairBarrier(): () => Promise<void> {
  const ready = Promise.withResolvers<void>();
  let arrivals = 0;
  return () => {
    if (++arrivals === 2) ready.resolve();
    return ready.promise;
  };
}

export async function replayPair<T>(invoke: () => Promise<T>): Promise<[T, T]> {
  const ownsClock = !vi.isFakeTimers();
  if (ownsClock) vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const start = () => Promise.resolve().then(invoke);
    const [first, second] = await Promise.allSettled([start(), start()]);
    if (first.status === "rejected") throw first.reason;
    if (second.status === "rejected") throw second.reason;
    return [first.value, second.value];
  } finally {
    if (ownsClock) vi.useRealTimers();
  }
}

// Vitest can bypass a factory mock when two dynamic imports race. Hold the
// first call at the mocked command until the second call reaches it too.
// The clock stays frozen for both calls.
export function commandRace() {
  const loaded = Promise.withResolvers<void>();
  const together = pairBarrier();
  let first = true;
  return {
    async arrive() {
      loaded.resolve();
      await together();
    },
    async invoke<T>(call: () => Promise<T>) {
      if (!first) await loaded.promise;
      first = false;
      return call();
    },
  };
}
