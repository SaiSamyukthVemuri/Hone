import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const MIGRATIONS = path.resolve(__dirname, "../../supabase/migrations");

interface Definition {
  file: string;
  body: string;
}

/**
 * Every `public.<fn>` body defined by the migrations up to and including `throughFile`, latest definition wins.
 * A definition the body pattern cannot parse is recorded, so a lookup of it fails instead of silently using an older body.
 */
function definitionsThrough(
  throughFile?: string,
  migrationsDir: string = MIGRATIONS,
): { defs: Map<string, Definition>; unparsed: Set<string> } {
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .filter((f) => throughFile === undefined || f <= throughFile);
  const defs = new Map<string, Definition>();
  const unparsed = new Set<string>();
  const header = /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\(/gi;
  const fn =
    /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\((?:(?!create\s+(?:or\s+replace\s+)?function\b)[\s\S])*?(\$\w*\$)([\s\S]*?)\2/gi;
  for (const file of files) {
    const src = readFileSync(path.join(migrationsDir, file), "utf8");
    const parsed = [...src.matchAll(fn)];
    for (const m of parsed) {
      defs.set(m[1], { file, body: m[3] });
      unparsed.delete(m[1]);
    }
    const names = parsed.map((m) => m[1]);
    for (const m of src.matchAll(header)) {
      const i = names.indexOf(m[1]);
      if (i === -1) unparsed.add(m[1]);
      else names.splice(i, 1);
    }
  }
  return { defs, unparsed };
}

const withoutComments = (sql: string) =>
  sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");

/**
 * The order in which a SQL function first takes a row lock on each table, with
 * every call to another `public.` function expanded in place. A row lock is a
 * `select ... for update | no key update | share` or an `update`. Inserts are
 * new rows and take no lock another transaction can hold.
 */
export function sqlFirstAcquisitionOrder(
  fnName: string,
  opts: { tables: readonly string[]; throughFile?: string; migrationsDir?: string },
): { file: string; order: string[] } {
  const { defs, unparsed } = definitionsThrough(opts.throughFile, opts.migrationsDir);
  const lookup = (name: string) => {
    if (unparsed.has(name)) throw new Error(`a migration defines public.${name} in a form this reader cannot parse`);
    return defs.get(name);
  };
  const root = lookup(fnName);
  if (!root) throw new Error(`no migration defines public.${fnName}`);
  const order: string[] = [];
  const event =
    /from\s+public\.(\w+)[^;]*?\bfor\s+(?:update|no key update|share|key share)\b|update\s+public\.(\w+)|public\.(\w+)\s*\(/gi;

  const visit = (body: string, stack: string[]) => {
    for (const m of withoutComments(body).matchAll(event)) {
      const table = m[1] ?? m[2];
      if (table) {
        if (opts.tables.includes(table) && !order.includes(table)) order.push(table);
        continue;
      }
      const callee = lookup(m[3]);
      if (callee && !stack.includes(m[3])) visit(callee.body, [...stack, m[3]]);
    }
  };
  visit(root.body, [fnName]);
  return { file: root.file, order };
}
