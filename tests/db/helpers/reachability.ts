export type ReachabilityGraph = {
  readonly functionCalls: Readonly<Record<string, readonly string[]>>;
  readonly functionTables: Readonly<Record<string, readonly string[]>>;
  readonly tableTriggers: Readonly<Record<string, readonly string[]>>;
  readonly tableFkActions: Readonly<Record<string, readonly string[]>>;
  readonly appFunctions: readonly string[];
  readonly appTables: readonly string[];
};

export type Reachability = {
  readonly functions: ReadonlySet<string>;
  readonly tables: ReadonlySet<string>;
  readonly pathTo: ReadonlyMap<string, string>;
};

type Node = { kind: "fn" | "table"; name: string };
const key = (n: Node) => `${n.kind}:${n.name}`;

export function computeReachability(graph: ReachabilityGraph): Reachability {
  const visited = new Set<string>();
  const parent = new Map<string, string>();
  const queue: Node[] = [];

  const push = (node: Node, from: string | null): void => {
    const k = key(node);
    if (visited.has(k)) return;
    visited.add(k);
    if (from !== null) parent.set(k, from);
    queue.push(node);
  };

  for (const name of graph.appFunctions) push({ kind: "fn", name }, null);
  for (const name of graph.appTables) push({ kind: "table", name }, null);

  while (queue.length > 0) {
    const node = queue.shift()!;
    const here = key(node);
    if (node.kind === "fn") {
      for (const callee of graph.functionCalls[node.name] ?? []) {
        push({ kind: "fn", name: callee }, here);
      }
      for (const table of graph.functionTables[node.name] ?? []) {
        push({ kind: "table", name: table }, here);
      }
    } else {
      for (const fn of graph.tableTriggers[node.name] ?? []) {
        push({ kind: "fn", name: fn }, here);
      }
      for (const child of graph.tableFkActions[node.name] ?? []) {
        push({ kind: "table", name: child }, here);
      }
    }
  }

  const functions = new Set<string>();
  const tables = new Set<string>();
  for (const k of visited) {
    const [kind, ...rest] = k.split(":");
    const name = rest.join(":");
    if (kind === "fn") functions.add(name);
    else tables.add(name);
  }

  const pathTo = new Map<string, string>();
  for (const table of tables) {
    const steps: string[] = [];
    let cursor: string | undefined = `table:${table}`;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      steps.unshift(cursor.replace("fn:", "").replace("table:", ""));
      cursor = parent.get(cursor);
    }
    pathTo.set(table, ["app", ...steps].join(" -> "));
  }

  return { functions, tables, pathTo };
}

export function deadClaimViolations(
  deadResources: readonly string[],
  reach: Reachability,
): string[] {
  return deadResources
    .filter((resource) => reach.tables.has(resource))
    .map((resource) => `${resource} is reachable: ${reach.pathTo.get(resource)}`)
    .sort();
}

export type FkConstraintRow = {
  readonly parent_table: string;
  readonly child_table: string;
  readonly confdeltype: string;
  readonly confupdtype: string;
};

export const MUTATING_FK_ACTIONS: ReadonlySet<string> = new Set(["c", "n", "d"]);

export function fkActionEdges(
  rows: readonly FkConstraintRow[],
): Record<string, string[]> {
  const edges: Record<string, string[]> = {};
  for (const row of rows) {
    if (
      !MUTATING_FK_ACTIONS.has(row.confdeltype) &&
      !MUTATING_FK_ACTIONS.has(row.confupdtype)
    ) {
      continue;
    }
    const children = (edges[row.parent_table] ??= []);
    if (!children.includes(row.child_table)) children.push(row.child_table);
  }
  return edges;
}
