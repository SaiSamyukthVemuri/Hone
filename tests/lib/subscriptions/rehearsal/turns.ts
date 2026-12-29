// Runs several requests at once, but lets only one take a step at a time, in an order the test decides. A step is one call
// to the database or to Stripe that reads or changes a purchase. everyOrder tries each possible order of the steps.

import { AsyncLocalStorage } from "node:async_hooks";
import type { FakeStripe } from "./fake-stripe";

const PURCHASE_STEP = /\/rpc\/(claim|bind|expire|release)_hone_|\/rpc\/(apply_hone_\w*invoice|record_hone_(checkout_consents|subscription_canceled))|\/v1\/(checkout\/sessions|subscriptions)/;
type Actors<T> = Record<string, () => Promise<T>>;
type Choose = (ready: string[]) => string;

const who = new AsyncLocalStorage<string>();
let turns: Turns | null = null;

class Turns {
  readonly taken: string[] = [];
  private readonly parked = new Map<string, () => void>();
  private running = 0;
  private settle: () => void = () => undefined;

  async run<T>(actors: Actors<T>, choose: Choose): Promise<Record<string, T>> {
    const answers: Record<string, T> = {};
    const all = Object.entries(actors).map(async ([name, act]) => {
      this.running++;
      try {
        answers[name] = await who.run(name, act);
      } finally {
        this.running--;
        this.settle();
      }
    });
    const failed = Promise.all(all);
    failed.catch(() => undefined);
    for (;;) {
      while (this.running > 0) await new Promise<void>((resolve) => { this.settle = resolve; });
      if (this.parked.size === 0) break;
      const next = choose([...this.parked.keys()].sort());
      const go = this.parked.get(next)!;
      this.parked.delete(next);
      this.running++;
      go();
    }
    await failed;
    return answers;
  }

  wait(step: string): Promise<void> {
    const name = who.getStore()!;
    this.running--;
    return new Promise((resolve) => {
      this.parked.set(name, () => { this.taken.push(name + ": " + step); resolve(); });
      this.settle();
    });
  }
}

/** Call once a test, after the rehearsal is made. "answer" may replace what the database says, to prove that a test notices it. */
export function watchSteps(stripe: FakeStripe, answer: (step: string) => unknown = () => undefined): void {
  const gated = (fetcher: typeof fetch, fake: boolean) => (async (input: unknown, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!turns || !who.getStore() || !PURCHASE_STEP.test(url)) return fetcher(input as RequestInfo, init);
    const step = (init?.method ?? "GET") + " " + new URL(url).pathname.replace(/^\/(rest\/v1\/rpc|v1)\//, "");
    await turns.wait(step);
    const said = fake ? undefined : answer(step);
    return said === undefined ? fetcher(input as RequestInfo, init) : Response.json(said);
  }) as typeof fetch;
  Object.assign(stripe, { fetch: gated(stripe.fetch as typeof fetch, true) });
  if (!plain) plain = globalThis.fetch;
  globalThis.fetch = gated(plain, false);
}
let plain: typeof fetch | null = null;
export function stopWatching(): void {
  if (plain) globalThis.fetch = plain;
}

/** Gives a request without a call of its own, like the buyer who pays at Stripe, a step in the order. */
export const step = async (name: string): Promise<void> => (turns ? turns.wait(name) : undefined);

export async function inTurns<T>(actors: Actors<T>, choose: Choose): Promise<{ answers: Record<string, T>; steps: string[] }> {
  const own = new Turns();
  turns = own;
  try {
    return { answers: await own.run(actors, choose), steps: own.taken };
  } finally {
    turns = null;
  }
}

/** Plays every order there is, or the first "most". Returns how many it played. */
export async function everyOrder(play: (choose: Choose) => Promise<string[]>, most = Infinity): Promise<number> {
  let plan: number[] = [];
  for (let played = 1; ; played++) {
    const seen: { took: number; of: number }[] = [];
    const choose: Choose = (ready) => {
      const took = plan[seen.length] ?? 0;
      if (took >= ready.length) throw new Error("the same order gave other steps");
      seen.push({ took, of: ready.length });
      return ready[took];
    };
    await play(choose);
    while (seen.length > 0 && seen[seen.length - 1].took + 1 >= seen[seen.length - 1].of) seen.pop();
    if (seen.length === 0 || played >= most) return played;
    plan = [...seen.slice(0, -1).map((s) => s.took), seen[seen.length - 1].took + 1];
  }
}
