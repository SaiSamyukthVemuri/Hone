export const RECEIPT_DOCS = "docs/production/pending-releases/README.md and docs/engineering/deploy-before-apply.md";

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

const SAYS_APP_INDEPENDENT = /^\s*app(?:lication)?[- ]independent\b/i;
export const APPLY_FIRST_HEADER = "-- ORDER: apply this BEFORE the application change ships";
export const APP_INDEPENDENT_HEADER = "-- ORDER: app-independent (only the database uses what it changes; no app code reads or writes it, now or later)";
export const ORDER_RULE_CUTOFF = "0454";
const versionOf = (m) => (/(?:^|\/)([0-9]{4})_[^/]*\.sql$/.exec(m) || [])[1] ?? "9999";

function orderSegments(sql) {
  const text = leadingComment(sql);
  const labels = [...text.matchAll(ORDER_LABEL)];
  return labels.map((m, i) => {
    const start = m.index + m[0].length;
    const end = i + 1 < labels.length ? labels[i + 1].index : text.length;
    return text.slice(start, Math.min(end, start + 400));
  });
}

export function declaresApplyFirst(sql) {
  return orderSegments(sql).some((segment) => SAYS_APP_AFTER.some((re) => re.test(segment)));
}

export function declaresAppIndependent(sql) {
  return !declaresApplyFirst(sql) && orderSegments(sql).some((segment) => SAYS_APP_INDEPENDENT.test(segment));
}

export function checkDeployFields(file, receipt, declared, { migrationText, isNew = () => false }) {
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
  const unordered = declared.filter((m) => (versionOf(m) > ORDER_RULE_CUTOFF || isNew(m)) && !declaresApplyFirst(migrationText(m) ?? "") && !declaresAppIndependent(migrationText(m) ?? ""));
  if (unordered.length) {
    return {
      ok: false,
      reason: `${file}: ${unordered.join(", ")} has no ORDER header; every new migration, and every migration above ${ORDER_RULE_CUTOFF}, states its order in its leading comment, either "${APPLY_FIRST_HEADER}" or "${APP_INDEPENDENT_HEADER}"; see ${RECEIPT_DOCS}`,
    };
  }
  const applyFirst = declared.filter((m) => declaresApplyFirst(migrationText(m) ?? ""));
  if (mode === "safe" && applyFirst.length) {
    return {
      ok: false,
      reason: `${file}: ${applyFirst.join(", ")} orders its apply BEFORE the application ships, so deploy_before_apply must be "requires_apply_first" and the PR merges only after the apply; see ${RECEIPT_DOCS}`,
    };
  }
  if (mode === "requires_apply_first" && !applyFirst.length) {
    return {
      ok: false,
      reason: `${file}: deploy_before_apply is "requires_apply_first", so one of its migrations must say so in its header: "${APPLY_FIRST_HEADER}"; see ${RECEIPT_DOCS}`,
    };
  }
  return { ok: true };
}
