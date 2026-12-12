type Row = Record<string, unknown>;

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0, quoted = false, start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"' && s[i - 1] !== "\\") quoted = !quoted;
    if (quoted) continue;
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === "," && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out.filter((t) => t.length > 0);
}

const literal = (v: string) => (v.startsWith('"') ? (JSON.parse(v) as string) : v);

function compare(column: string, a: unknown, b: string): number {
  if (column === "starts_at") return Date.parse(String(a)) - Date.parse(b);
  const x = String(a);
  return x < b ? -1 : x > b ? 1 : 0;
}

function term(t: string, row: Row): boolean {
  const group = /^(and|or)\((.*)\)$/s.exec(t);
  if (group) {
    const parts = splitTop(group[2]).map((p) => term(p, row));
    return group[1] === "and" ? parts.every(Boolean) : parts.some(Boolean);
  }
  const m = /^([a-z_]+)\.(gte|gt|lte|lt|eq|in|is)\.(.*)$/s.exec(t);
  if (!m) throw new Error(`unsupported filter term ${t}`);
  const [, column, op, raw] = m;
  const value = row[column];
  if (op === "is") return raw === "null" ? value === null || value === undefined : false;
  if (op === "in") {
    if (!raw.startsWith("(") || !raw.endsWith(")")) throw new Error(`bad in list ${t}`);
    return splitTop(raw.slice(1, -1)).map(literal).includes(String(value));
  }
  const c = compare(column, value, literal(raw));
  return op === "gte" ? c >= 0 : op === "gt" ? c > 0 : op === "lte" ? c <= 0 : op === "lt" ? c < 0 : c === 0;
}

export function matchesPostgrestOr(expr: string, row: Row): boolean {
  return splitTop(expr).some((t) => term(t, row));
}
