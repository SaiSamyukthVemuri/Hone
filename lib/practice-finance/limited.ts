export function limited(most: number): <T>(job: () => PromiseLike<T>) => Promise<T> {
  let running = 0;
  const waiting: Array<() => void> = [];
  return async (job) => {
    if (running < most) running += 1;
    else await new Promise<void>((go) => { waiting.push(go); });
    try {
      return await job();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else running -= 1;
    }
  };
}
