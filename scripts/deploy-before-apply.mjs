import { classify, dependenciesFor } from "./classify-changes.mjs";

export const RECEIPT_DOCS = "docs/production/pending-releases/README.md and CLAUDE.md §2 (Deploy before apply)";
const NON_SHIPPING = [/^tests\//, /^e2e[a-z-]*\//, /^\.github\//, /^scripts\//, /^playwright(\.[\w.-]+)?\.config\./, /^vitest(\.[\w.-]+)?\.config\./, /^eslint\.config\./];

export function leadingComment(sql) {
  const out = [];
  for (const line of sql.split("\n")) {
    if (!/^\s*(--|$)/.test(line)) break;
    out.push(line.replace(/^\s*-*\s*/, ""));
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

const ORDER_LABEL = /\b(?:(?:deploy(?:ment)?|apply)\s+)?order\s*:/gi;
const SAYS_APP_AFTER = [
  /\bappl(?:y|ied|ies)\b[^.;]*?\bbefore\b[^.;]*?\b(?:app|application)\b/i,
  /\b(?:app|application)\b[^.;]*?\b(?:ships?|shipp\w*|deploy\w*)\b[^.;]*?\bafter\b/i,
  /\b(?:ship\w*|deploy\w*)\b[^.;]*?\b(?:app|application)\b[^.;]*?\bafter\b[^.;]*?\bappl(?:y|ied|ies)\b/i,
  /\bmigration\s+first\b[^.;]*?\b(?:app|application)\b/i,
];

export function declaresApplyFirst(sql) {
  const text = leadingComment(sql);
  const labels = [...text.matchAll(ORDER_LABEL)];
  return labels.some((m, i) => {
    const start = m.index + m[0].length;
    const end = i + 1 < labels.length ? labels[i + 1].index : text.length;
    const segment = text.slice(start, Math.min(end, start + 400));
    return SAYS_APP_AFTER.some((re) => re.test(segment));
  });
}

let cachedDeps = null;
export function shippingPaths(changed, deps) {
  const candidates = changed.filter((f) => !NON_SHIPPING.some((re) => re.test(f)));
  if (!candidates.length) return [];
  const d = deps ?? (cachedDeps ??= dependenciesFor());
  return candidates.filter((f) => classify([f], d).application);
}

export function checkDeployFields(file, receipt, declared, { migrationText, shipping }) {
  const mode = receipt.deploy_before_apply;
  if (!declared.length) {
    if (mode !== undefined || receipt.deploy_before_apply_reason !== undefined) {
      return { ok: false, reason: `${file}: deploy_before_apply belongs only on a receipt whose migrations are not empty` };
    }
    return { ok: true };
  }
  const why = receipt.deploy_before_apply_reason;
  if ((mode !== "safe" && mode !== "requires_apply_first") || typeof why !== "string" || !why.trim()) {
    return {
      ok: false,
      reason: `${file}: a receipt with migrations needs deploy_before_apply ("safe" or "requires_apply_first") and deploy_before_apply_reason (one sentence); see ${RECEIPT_DOCS}`,
    };
  }
  const applyFirst = declared.filter((m) => declaresApplyFirst(migrationText(m) ?? ""));
  const ships = mode === "safe" && applyFirst.length ? shipping() : [];
  if (ships.length) {
    return {
      ok: false,
      reason: `${file}: ${applyFirst.join(", ")} orders its apply BEFORE the application ships, and this PR ships ${ships.slice(0, 3).join(", ")}${ships.length > 3 ? ", ..." : ""}, so deploy_before_apply must be "requires_apply_first" (or split the migration into its own PR); see ${RECEIPT_DOCS}`,
    };
  }
  if (mode === "requires_apply_first" && !applyFirst.length) {
    return {
      ok: false,
      reason: `${file}: deploy_before_apply is "requires_apply_first", so one of its migrations must say so in its header: "-- ORDER: apply this BEFORE the application change ships"; see ${RECEIPT_DOCS}`,
    };
  }
  return { ok: true };
}
