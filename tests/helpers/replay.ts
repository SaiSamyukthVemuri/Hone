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
