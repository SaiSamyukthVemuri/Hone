/**
 * A Supabase read resolves to `{ data, error }` and never throws. Destructuring
 * `data` (or `count`) without `error` turns a failed read into `null`, which the
 * code then shows as "nothing recorded". That shipped as a clinical "No recorded
 * visits yet" over a failed read (c2d586578) and as dozens of siblings since.
 *
 * Existing sites are recorded by identity, not by count, so fixing one recorded
 * site never pays for a new one in the same file.
 */
import path from "node:path";

const READ_METHODS = new Set(["from", "rpc", "schema"]);
const RESULT_KEYS = new Set(["data", "count"]);

const keyName = (property) => {
  if (property.type !== "Property") return null;
  if (property.key.type === "Identifier" && !property.computed) return property.key.name;
  if (property.key.type === "Literal") return String(property.key.value);
  return null;
};

/** The `.from(` / `.rpc(` / `.schema(` call of a query chain, or null when the chain is not a Supabase read or ends in `.throwOnError()`. */
function supabaseReadCall(node) {
  let at = node;
  let read = null;
  while (at) {
    if (at.type === "ChainExpression" || at.type === "TSNonNullExpression" || at.type === "TSAsExpression") {
      at = at.expression;
    } else if (at.type === "CallExpression") {
      const callee = at.callee.type === "ChainExpression" ? at.callee.expression : at.callee;
      if (callee.type === "MemberExpression" && !callee.computed) {
        if (callee.property.name === "throwOnError") return null;
        if (READ_METHODS.has(callee.property.name)) read = at;
      }
      at = callee.type === "MemberExpression" ? callee.object : null;
    } else if (at.type === "MemberExpression") {
      at = at.object;
    } else {
      break;
    }
  }
  return read;
}

function enclosingFunctionName(node) {
  for (let at = node.parent; at; at = at.parent) {
    if (at.type === "FunctionDeclaration" && at.id) return at.id.name;
    if (at.type === "FunctionExpression" || at.type === "ArrowFunctionExpression") {
      const owner = at.parent;
      if (owner?.type === "VariableDeclarator" && owner.id.type === "Identifier") return owner.id.name;
      if ((owner?.type === "Property" || owner?.type === "MethodDefinition") && owner.key.type === "Identifier") return owner.key.name;
      if (at.id) return at.id.name;
      return "<anonymous>";
    }
  }
  return "<module>";
}

/** A line-independent identity: enclosing function, the destructure as written, and the table or function read. */
function siteOf(node, readCall, sourceCode) {
  const method = readCall.callee.type === "ChainExpression" ? readCall.callee.expression.property.name : readCall.callee.property.name;
  const first = readCall.arguments[0];
  const target = first?.type === "Literal" ? JSON.stringify(first.value) : "?";
  const pattern = sourceCode.getText(node.id).replace(/\s+/g, " ");
  return `${enclosingFunctionName(node)} ${pattern} ${method}(${target})`;
}

export const noDroppedReadError = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { recorded: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } } },
        additionalProperties: false,
      },
    ],
    messages: {
      dropped:
        "Destructure `error` from this Supabase read and branch on it before trusting `{{key}}`. A failed read resolves to `{{key}}: null`, which reads as \"none\" (c2d586578). Site: {{site}}",
      stale:
        "The read-error record lists a site this file no longer has. Delete it from scripts/eslint/no-dropped-read-error.baseline.json. Site: {{site}}",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const file = path.relative(context.cwd ?? process.cwd(), context.filename ?? context.getFilename()).split(path.sep).join("/");
    const unspent = [...(context.options[0]?.recorded?.[file] ?? [])];
    return {
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || node.init?.type !== "AwaitExpression") return;
        const readCall = supabaseReadCall(node.init.argument);
        if (!readCall) return;
        const keys = node.id.properties.map(keyName);
        if (node.id.properties.some((p) => p.type === "RestElement") || keys.includes("error")) return;
        const key = keys.find((k) => RESULT_KEYS.has(k));
        if (!key) return;
        const site = siteOf(node, readCall, sourceCode);
        const at = unspent.indexOf(site);
        if (at !== -1) {
          unspent.splice(at, 1);
          return;
        }
        context.report({ node: node.id, messageId: "dropped", data: { key, site } });
      },
      "Program:exit"(program) {
        for (const site of unspent) context.report({ node: program, messageId: "stale", data: { site } });
      },
    };
  },
};

/**
 * The record left after dropping stale sites, for READS_RATCHET_WRITE=1.
 * `stale` lists each stale report as `{ file, site }`. Each file's record is a
 * multiset: one stale report removes one occurrence from that file only, so a
 * fixed site never takes an identical site elsewhere, or its unfixed twin in
 * the same file, out of the record.
 */
export function pruneRecorded(recorded, stale) {
  const next = Object.fromEntries(Object.entries(recorded).map(([file, sites]) => [file, [...sites]]));
  for (const { file, site } of stale) {
    const sites = next[file];
    const at = sites ? sites.indexOf(site) : -1;
    if (at === -1) throw new Error(`stale report for a site ${file} does not record: ${site}`);
    sites.splice(at, 1);
  }
  return Object.fromEntries(Object.entries(next).filter(([, sites]) => sites.length > 0));
}

/**
 * Each recorded site whose occurrence count in `proposed` exceeds its count in
 * `target`. A pull request may only remove recorded sites: the lint trusts the
 * record on the PR branch, so a record that grows would exempt the new read it
 * arrived with.
 */
export function recordGrowth(target, proposed) {
  const counts = (sites = []) => sites.reduce((m, s) => m.set(s, (m.get(s) ?? 0) + 1), new Map());
  const growth = [];
  for (const [file, sites] of Object.entries(proposed)) {
    const before = counts(target[file]);
    for (const [site, after] of counts(sites)) {
      const was = before.get(site) ?? 0;
      if (after > was) growth.push({ file, site, target: was, proposed: after });
    }
  }
  return growth;
}

export const readsPlugin ={ rules: { "no-dropped-read-error": noDroppedReadError } };
