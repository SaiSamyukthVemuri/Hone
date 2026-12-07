/**
 * An exhaustive explicit-state checker for row-lock protocols.
 *
 * Each actor is one Postgres transaction under READ COMMITTED: a fixed list of
 * steps, each either a row lock (blocks while another transaction holds it) or
 * an action that reads and writes rows. Writes stay private to the transaction
 * until it commits; an unlocked read sees committed rows plus its own writes.
 * The checker explores every interleaving and reports the shortest trace to the
 * first state that breaks an invariant. A wait-for cycle is always a violation:
 * Postgres resolves one by aborting a transaction with 40P01.
 */

export type Store = Readonly<Record<string, string | null>>;

export interface Tx {
  read(key: string): string | null;
  write(key: string, value: string | null): void;
  readonly locals: Record<string, string | null>;
}

/** An action returns nothing to continue, or ends the transaction. */
export type ActionResult = void | { commit: string } | { abort: string };

export type Step =
  | { kind: "lock"; table: string; label: string; row: (tx: Tx) => string | null }
  | { kind: "act"; label: string; run: (tx: Tx) => ActionResult };

export interface Program {
  name: string;
  steps: readonly Step[];
}

interface ActorState {
  pc: number;
  locals: Record<string, string | null>;
  pending: Record<string, string | null>;
  held: string[];
  outcome: string | null;
}

interface World {
  committed: Record<string, string | null>;
  actors: ActorState[];
}

export interface Violation {
  invariant: string;
  trace: string[];
}

export interface CheckResult {
  states: number;
  violation: Violation | null;
  outcomes: Set<string>;
}

export type Invariant = { name: string; holds: (committed: Store, outcomes: (string | null)[]) => boolean };

const lockKey = (table: string, row: string) => `${table}:${row}`;

function txFor(world: World, actor: ActorState): Tx {
  return {
    read: (key) => (key in actor.pending ? actor.pending[key] : (world.committed[key] ?? null)),
    write: (key, value) => {
      actor.pending[key] = value;
    },
    locals: actor.locals,
  };
}

function holderOf(world: World, key: string): number {
  return world.actors.findIndex((a) => a.outcome === null && a.held.includes(key));
}

function clone(world: World): World {
  return structuredClone(world);
}

function serialise(world: World): string {
  return JSON.stringify(world);
}

function finish(world: World, i: number, outcome: string, commit: boolean): void {
  const actor = world.actors[i];
  if (commit) Object.assign(world.committed, actor.pending);
  actor.pending = {};
  actor.held = [];
  actor.outcome = outcome;
}

/** The lock key actor i is blocked on, or null when it can move. */
function blockedOn(world: World, programs: readonly Program[], i: number): string | null {
  const actor = world.actors[i];
  const step = programs[i].steps[actor.pc];
  if (actor.outcome !== null || !step || step.kind !== "lock") return null;
  const row = step.row(txFor(clone(world), structuredClone(actor)));
  if (row === null) return null;
  const key = lockKey(step.table, row);
  const holder = holderOf(world, key);
  return holder === -1 || holder === i ? null : key;
}

function waitCycle(world: World, programs: readonly Program[]): number[] | null {
  const waitsFor = world.actors.map((_, i) => {
    const key = blockedOn(world, programs, i);
    return key === null ? -1 : holderOf(world, key);
  });
  for (let start = 0; start < waitsFor.length; start++) {
    const seen: number[] = [];
    let at = start;
    while (at !== -1 && !seen.includes(at)) {
      seen.push(at);
      at = waitsFor[at];
    }
    if (at === start) return seen;
  }
  return null;
}

/** Advance actor i by one step, returning a description, or null when it cannot move. */
function advance(world: World, programs: readonly Program[], i: number): string | null {
  const actor = world.actors[i];
  const program = programs[i];
  if (actor.outcome !== null) return null;
  const step = program.steps[actor.pc];
  if (!step) {
    finish(world, i, "committed", true);
    return `${program.name}: commit`;
  }
  const tx = txFor(world, actor);
  if (step.kind === "lock") {
    const row = step.row(tx);
    if (row === null) {
      actor.pc++;
      return `${program.name}: ${step.label} (no row, skipped)`;
    }
    const key = lockKey(step.table, row);
    const holder = holderOf(world, key);
    if (holder !== -1 && holder !== i) return null;
    if (holder === -1) actor.held.push(key);
    actor.pc++;
    return `${program.name}: ${step.label} -> holds ${key}`;
  }
  const result = step.run(tx);
  actor.pc++;
  if (result && "commit" in result) {
    finish(world, i, result.commit, true);
    return `${program.name}: ${step.label} -> commits ${result.commit}`;
  }
  if (result && "abort" in result) {
    finish(world, i, result.abort, false);
    return `${program.name}: ${step.label} -> returns ${result.abort} (rolls back)`;
  }
  return `${program.name}: ${step.label}`;
}

export function check(
  programs: readonly Program[],
  initial: Store,
  invariants: readonly Invariant[],
): CheckResult {
  const start: World = {
    committed: { ...initial },
    actors: programs.map(() => ({ pc: 0, locals: {}, pending: {}, held: [], outcome: null })),
  };
  const parent = new Map<string, { from: string; via: string } | null>([[serialise(start), null]]);
  const queue: World[] = [start];
  const outcomes = new Set<string>();

  const traceTo = (key: string): string[] => {
    const steps: string[] = [];
    for (let at = parent.get(key); at; at = parent.get(at.from)) steps.unshift(at.via);
    return steps;
  };

  while (queue.length > 0) {
    const world = queue.shift()!;
    const key = serialise(world);

    const cycle = waitCycle(world, programs);
    if (cycle) {
      const names = cycle.map((i) => programs[i].name).join(" -> ");
      return { states: parent.size, outcomes, violation: { invariant: `no deadlock (wait-for cycle ${names})`, trace: traceTo(key) } };
    }
    const results = world.actors.map((a) => a.outcome);
    for (const inv of invariants) {
      if (!inv.holds(world.committed, results)) {
        return { states: parent.size, outcomes, violation: { invariant: inv.name, trace: traceTo(key) } };
      }
    }
    if (results.every((r) => r !== null)) outcomes.add(results.join(" | "));

    for (let i = 0; i < programs.length; i++) {
      const next = clone(world);
      const via = advance(next, programs, i);
      if (via === null) continue;
      const nextKey = serialise(next);
      if (parent.has(nextKey)) continue;
      parent.set(nextKey, { from: key, via });
      queue.push(next);
    }
  }
  return { states: parent.size, outcomes, violation: null };
}

/**
 * The order in which a program first acquires each table's row lock, read off
 * its steps. Compared against the same projection of the SQL so the model
 * cannot drift from the migrations it describes.
 */
export function firstAcquisitionOrder(program: Program): string[] {
  const order: string[] = [];
  for (const step of program.steps) {
    if (step.kind === "lock" && !order.includes(step.table)) order.push(step.table);
  }
  return order;
}
