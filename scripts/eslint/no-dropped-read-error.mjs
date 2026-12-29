import path from "node:path";

const READ_METHODS = new Set(["from", "rpc", "schema"]);
const RESULT_KEYS = new Set(["data", "count"]);

const keyName = (node) => {
  const key = node.type === "MemberExpression" ? node.property : node.key;
  if (key?.type === "Identifier" && !node.computed) return key.name;
  if (key?.type === "Literal") return String(key.value);
  return null;
};

const WRAPPERS = new Set(["ChainExpression", "TSNonNullExpression", "TSAsExpression", "TSTypeAssertion", "TSSatisfiesExpression"]);

function unwrap(node) {
  while (node && WRAPPERS.has(node.type)) node = node.expression;
  return node;
}

function awaitedQuery(node, { direct = false } = {}) {
  const result = unwrap(node);
  if (result?.type !== "AwaitExpression") return null;
  let at = unwrap(result.argument);
  let read = null;
  let deletion = false;
  while (at) {
    if (at.type === "CallExpression") {
      const callee = unwrap(at.callee);
      if (callee.type !== "MemberExpression") break;
      const method = keyName(callee);
      if (method === "throwOnError") return null;
      if (direct && method === "then" && at.arguments.length) return null;
      if (method === "delete") deletion = true;
      if (READ_METHODS.has(method)) read = at;
      at = callee;
    }
    if (at.type !== "MemberExpression") break;
    at = unwrap(at.object);
  }
  return read && { read, deletion };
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

function siteOf(node, readCall, sourceCode) {
  const method = keyName(unwrap(readCall.callee));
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
      projected:
        "Check the Supabase result's `error` before reading `{{key}}`, or call `throwOnError()` on the query.",
      discardedDelete:
        "Check the Supabase delete result's `error` or call `throwOnError()`. Awaiting a failed delete alone can still report success.",
      stale:
        "The read-error record lists a site this file no longer has. Delete it from scripts/eslint/no-dropped-read-error.baseline.json. Site: {{site}}",
    },
  },
  create(context) {
    const sourceCode = context.sourceCode ?? context.getSourceCode();
    const file = path.relative(context.cwd ?? process.cwd(), context.filename ?? context.getFilename()).split(path.sep).join("/");
    const unspent = [...(context.options[0]?.recorded?.[file] ?? [])];
    return {
      MemberExpression(node) {
        const key = keyName(node);
        if (!RESULT_KEYS.has(key) || !awaitedQuery(node.object, { direct: true })) return;
        context.report({ node: node.property, messageId: "projected", data: { key } });
      },
      ExpressionStatement(node) {
        if (awaitedQuery(node.expression, { direct: true })?.deletion) context.report({ node, messageId: "discardedDelete" });
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern") return;
        const readCall = awaitedQuery(node.init)?.read;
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
