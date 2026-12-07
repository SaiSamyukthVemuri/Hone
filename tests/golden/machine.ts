/**
 * Exhaustive explicit-state checker for golden-path state machines (TLC-style,
 * in TypeScript so it runs in the unit lane with no JVM download; see
 * docs/decisions/adr-golden-0003-golden-paths-change-with-proofs.md).
 *
 * A model is a set of initial states, guarded actions and invariants. The
 * checker explores every reachable state breadth-first and reports the
 * shortest trace to the first state that breaks an invariant. `fired` records
 * which actions ever ran, so a test can prove the model is not vacuous.
 */

export interface Action<S> {
  name: string;
  /** Every successor this action can produce from `s` (empty = not enabled). */
  next(s: S): S[];
}

export interface Invariant<S> {
  name: string;
  holds(s: S): boolean;
}

export interface Machine<S> {
  name: string;
  init: S[];
  actions: Action<S>[];
  invariants: Invariant<S>[];
}

export interface CheckResult {
  states: number;
  violation: { invariant: string; trace: string[] } | null;
  fired: Set<string>;
  /** "from->to" status edges taken, when check() was given a statusOf projection. */
  edges: Set<string>;
}

const key = (s: unknown) => JSON.stringify(s);

export function check<S>(m: Machine<S>, opts: { maxStates?: number; statusOf?: (s: S) => readonly string[] } = {}): CheckResult {
  const { maxStates = 200_000, statusOf } = opts;
  const seen = new Map<string, { parent: string | null; via: string }>();
  const queue: S[] = [];
  const fired = new Set<string>();
  const edges = new Set<string>();
  const trace = (k: string) => {
    const out: string[] = [];
    for (let cur: string | null = k; cur !== null; cur = seen.get(cur)!.parent) out.unshift(`${seen.get(cur)!.via} -> ${cur}`);
    return out;
  };
  const visit = (s: S, parent: string | null, via: string) => {
    const k = key(s);
    if (seen.has(k)) return null;
    seen.set(k, { parent, via });
    const broken = m.invariants.find((inv) => !inv.holds(s));
    if (broken) return { invariant: broken.name, trace: trace(k) };
    queue.push(s);
    return null;
  };
  for (const s of m.init) {
    const v = visit(s, null, "init");
    if (v) return { states: seen.size, violation: v, fired, edges };
  }
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head];
    for (const a of m.actions) {
      for (const n of a.next(s)) {
        fired.add(a.name);
        if (statusOf) {
          const after = statusOf(n);
          statusOf(s).forEach((b, i) => {
            if (b !== after[i]) edges.add(`${b}->${after[i]}`);
          });
        }
        const v = visit(n, key(s), a.name);
        if (v) return { states: seen.size, violation: v, fired, edges };
        if (seen.size > maxStates) throw new Error(`${m.name}: state space exceeds ${maxStates}; bound the model`);
      }
    }
  }
  return { states: seen.size, violation: null, fired, edges };
}

/** Replace one action of a model: the building block of a must-fail mutant. */
export function mutate<S>(m: Machine<S>, name: string, next: Action<S>["next"]): Machine<S> {
  if (!m.actions.some((a) => a.name === name)) throw new Error(`${m.name} has no action ${name}`);
  return { ...m, name: `${m.name}~${name}`, actions: m.actions.map((a) => (a.name === name ? { name, next } : a)) };
}
