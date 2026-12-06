/**
 * A Supabase read resolves to `{ data, error }` and never throws. Destructuring
 * `data` (or `count`) without `error` turns a failed read into `null`, which the
 * code then shows as "nothing recorded". That shipped as a clinical "No recorded
 * visits yet" over a failed read (c2d586578) and as dozens of siblings since.
 */

const READ_METHODS = new Set(["from", "rpc", "schema"]);
const RESULT_KEYS = new Set(["data", "count"]);

const keyName = (property) => {
  if (property.type !== "Property") return null;
  if (property.key.type === "Identifier" && !property.computed) return property.key.name;
  if (property.key.type === "Literal") return String(property.key.value);
  return null;
};

/** True when the awaited expression is a query builder chain through `.from(`, `.rpc(` or `.schema(` that does not end in `.throwOnError()`. */
function isSupabaseRead(node) {
  let at = node;
  while (at) {
    if (at.type === "ChainExpression" || at.type === "TSNonNullExpression" || at.type === "TSAsExpression") {
      at = at.expression;
    } else if (at.type === "CallExpression") {
      const callee = at.callee.type === "ChainExpression" ? at.callee.expression : at.callee;
      if (callee.type === "MemberExpression" && !callee.computed && callee.property.name === "throwOnError") return false;
      if (callee.type === "MemberExpression" && !callee.computed && READ_METHODS.has(callee.property.name)) return true;
      at = callee.type === "MemberExpression" ? callee.object : null;
    } else if (at.type === "MemberExpression") {
      at = at.object;
    } else {
      return false;
    }
  }
  return false;
}

export const noDroppedReadError = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      dropped:
        "Destructure `error` from this Supabase read and branch on it before trusting `{{key}}`. A failed read resolves to `{{key}}: null`, which reads as \"none\" (c2d586578).",
    },
  },
  create(context) {
    return {
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || node.init?.type !== "AwaitExpression") return;
        if (!isSupabaseRead(node.init.argument)) return;
        const keys = node.id.properties.map(keyName);
        if (node.id.properties.some((p) => p.type === "RestElement") || keys.includes("error")) return;
        const key = keys.find((k) => RESULT_KEYS.has(k));
        if (key) context.report({ node: node.id, messageId: "dropped", data: { key } });
      },
    };
  },
};

export const readsPlugin = { rules: { "no-dropped-read-error": noDroppedReadError } };
