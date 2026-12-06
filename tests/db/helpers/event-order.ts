export type EventRow = {
  from_status: string | null;
  to_status: string;
  occurred_at: Date;
};

export type Linearization<T extends EventRow> =
  | { ok: true; chain: T[] }
  | { ok: false; reason: "no-head" | "no-chain" | "ambiguous"; detail: string };

const label = (r: EventRow) => `${r.from_status}->${r.to_status}`;

export function linearizeByTransitionChain<T extends EventRow>(rows: T[]): Linearization<T> {
  const heads = rows.filter((r) => r.from_status === null);
  if (heads.length !== 1) {
    return {
      ok: false,
      reason: "no-head",
      detail: `expected exactly one INSERT event, found ${heads.length}`,
    };
  }

  const used = rows.map(() => false);
  const path: T[] = [];
  const found: T[][] = [];
  const walk = (i: number): void => {
    if (found.length > 1) return;
    used[i] = true;
    path.push(rows[i]);
    if (path.length === rows.length) {
      found.push([...path]);
    } else {
      for (let j = 0; j < rows.length; j += 1) {
        if (!used[j] && rows[j].from_status === rows[i].to_status) walk(j);
      }
    }
    path.pop();
    used[i] = false;
  };
  walk(rows.indexOf(heads[0]));

  if (found.length === 0) {
    return {
      ok: false,
      reason: "no-chain",
      detail: `no ordering of these ${rows.length} events forms a single chain: ${rows.map(label).join(", ")}`,
    };
  }
  if (found.length > 1) {
    return {
      ok: false,
      reason: "ambiguous",
      detail:
        `${rows.length} events admit more than one ordering — this history repeats a ` +
        `transition, so its sequence cannot be recovered from the labels. Capture event ` +
        `identity at each operation boundary instead (see observedSequence in the WAIT-03 ` +
        `temporal suite); do NOT fall back to occurred_at, which is the evidence under test.`,
    };
  }
  return { ok: true, chain: found[0] };
}

export function firstInversion(rows: EventRow[]): string | null {
  for (let i = 1; i < rows.length; i += 1) {
    if (rows[i].occurred_at.getTime() < rows[i - 1].occurred_at.getTime()) {
      return `${label(rows[i - 1])}(${rows[i - 1].occurred_at.toISOString()}) -> ${label(rows[i])}(${rows[i].occurred_at.toISOString()})`;
    }
  }
  return null;
}
