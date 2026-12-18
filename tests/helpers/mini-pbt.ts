// A dependency-free stand-in for property testing: seeded random cases, a fixed run count, and a
// failure message with the seed and the failing case so it can be replayed. No shrinking.
//
//   MINI_PBT_SEED=<n>  replays a run;  MINI_PBT_RUNS=<n>  changes the run count.

export type Rand = {
  int: (min: number, max: number) => number;
  bool: () => boolean;
  pick: <T>(items: readonly T[]) => T;
  weighted: <T>(items: ReadonlyArray<readonly [number, () => T]>) => T;
  array: <T>(min: number, max: number, item: () => T) => T[];
};

export function rand(seed: number): Rand {
  let s = seed >>> 0 || 1;
  const next = () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    bool: () => next() < 0.5,
    pick: (items) => items[int(0, items.length - 1)],
    weighted: (items) => {
      const total = items.reduce((n, [w]) => n + w, 0);
      let r = next() * total;
      for (const [w, f] of items) if ((r -= w) < 0) return f();
      return items[items.length - 1][1]();
    },
    array: (min, max, item) => Array.from({ length: int(min, max) }, item),
  };
}

export async function forAll<T>(runs: number, sample: (r: Rand) => T, check: (value: T) => unknown | Promise<unknown>): Promise<void> {
  const base = Number(process.env.MINI_PBT_SEED ?? 20261213);
  const n = Number(process.env.MINI_PBT_RUNS ?? runs);
  for (let i = 0; i < n; i++) {
    const seed = base + i;
    const value = sample(rand(seed));
    try {
      await check(value);
    } catch (e) {
      const shown = JSON.stringify(value);
      throw new Error(`case ${i} failed (replay with MINI_PBT_SEED=${seed} MINI_PBT_RUNS=1)\ncase: ${shown.length > 2000 ? `${shown.slice(0, 2000)}...` : shown}\n${(e as Error).message}`);
    }
  }
}
