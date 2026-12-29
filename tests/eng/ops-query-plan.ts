type Node = Record<string, unknown>;

function metric(node: Node, key: string) {
  const count = node[key];
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
    throw new Error(`Missing or invalid ${key}`);
  }
  return count;
}

function flatten(value: unknown): Node[] {
  if (!value || typeof value !== "object" || !("Node Type" in value) ||
      typeof value["Node Type"] !== "string") throw new Error("Invalid PostgreSQL plan node");
  const node = value as Node;
  const children = node.Plans ?? [];
  if (!Array.isArray(children)) throw new Error("Invalid PostgreSQL child plans");
  return [node, ...children.flatMap(flatten)];
}

export function checkReadPlan(json: unknown, relation: string, expected: number, budget: number) {
  if (!Array.isArray(json) || json.length !== 1) throw new Error("Expected one EXPLAIN result");
  const nodes = flatten(json[0]?.Plan);
  const returned = metric(nodes[0], "Actual Rows");
  if (returned !== expected) throw new Error(`${relation} returned ${returned}, expected ${expected}`);
  const scans = nodes.filter((node) => node["Relation Name"] === relation);
  if (!scans.length) throw new Error(`No scan of ${relation}`);
  let examined = 0;
  for (const scan of scans) {
    const kind = scan["Node Type"];
    if (kind !== "Index Scan" && kind !== "Index Only Scan" && kind !== "Bitmap Heap Scan") {
      throw new Error(`${relation} used ${kind}`);
    }
    const loops = metric(scan, "Actual Loops");
    const removed = (key: string) => key in scan ? metric(scan, key) : 0;
    examined += loops * (metric(scan, "Actual Rows") + removed("Rows Removed by Filter") +
      removed("Rows Removed by Index Recheck"));
  }
  if (examined < returned || examined > budget) {
    throw new Error(`${relation} examined ${examined} rows for ${returned} results (budget ${budget})`);
  }
  return { returned, examined, scans: scans.map((node) => node["Node Type"]) };
}
