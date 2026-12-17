export const RECEIPT_DOCS = "docs/production/pending-releases/README.md and CLAUDE.md §2 (Deploy before apply)";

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

const hostedMaxOf = (text) => {
  try {
    const max = JSON.parse(text ?? "")?.hosted_migration_max;
    return typeof max === "string" && /^[0-9]{4}$/.test(max) ? max : null;
  } catch {
    return null;
  }
};

export function hostedVersionsFrom(recordText, baseRecordText) {
  let record;
  try {
    record = JSON.parse(recordText ?? "");
  } catch {
    return () => false;
  }
  const headMax = hostedMaxOf(recordText);
  const baseMax = hostedMaxOf(baseRecordText);
  if (!headMax || !baseMax) return () => false;
  const max = headMax < baseMax ? headMax : baseMax;
  const notHosted = new Set();
  let baseRecord = null;
  try {
    baseRecord = JSON.parse(baseRecordText ?? "");
  } catch {
    baseRecord = null;
  }
  for (const r of [record, baseRecord]) {
    for (const entry of Array.isArray(r?.hosted_out_of_order) ? r.hosted_out_of_order : []) {
      for (const v of Array.isArray(entry?.unhosted_below) ? entry.unhosted_below : []) notHosted.add(v);
    }
  }
  notHosted.add("0158");
  for (const entry of Array.isArray(record.hosted_without_repo_file) ? record.hosted_without_repo_file : []) notHosted.add(entry?.version);
  return (version) => /^[0-9]{4}$/.test(version) && version <= max && !notHosted.has(version);
}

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

export const DEPLOY_FIRST_HEADER = "-- ORDER: deploy-first-compatible (the old and the new application both work whether or not this migration is in production; the receipt names the tests that prove it)";
export const PROOF_KINDS = ["old_app_new_schema", "new_app_old_schema", "partial_rollout", "app_rollback_after_apply"];
export const SMS_PROOF_KINDS = ["consent", "stop_suppression"];
export const PROOF_FILE = /^(?:tests\/(?!db\/)(?:[\w-]+\/)*[\w-][\w.-]*\.test\.ts|tests\/db\/(?:[\w-]+\/)*[\w-][\w.-]*\.db\.test\.ts|e2e(?:-mobile|-payment|-google)?\/(?:[\w-]+\/)*[\w-][\w.-]*\.spec\.ts)$/;
const SMS_OR_CONSENT = /sms|consent|opt(?:ed)?_(?:in|out)|suppress|twilio/i;
export const DEPLOY_THEN_APPLY_HEADER = "-- ORDER: deploy-first (deploy the application, then apply; the old application on this schema is NOT supported, so an application rollback after the apply runs this migration's rollback first)";
export const ROLLBACK_ORDER = /\b(?:roll ?back|rollback|down file)\b[^.]*\bbefore\b[^.]*\b(?:app|application)\b/i;
const LABEL = { apply_first: "apply-first", deploy_first_compatible: "deploy-first-compatible", deploy_first: "deploy-first", app_independent: "app-independent" };

export function orderClass(sql) {
  if (declaresApplyFirst(sql)) return "apply_first";
  const block = [];
  for (const line of sql.split("\n")) {
    if (!/^\s*(--|$)/.test(line)) break;
    block.push(line.trim());
  }
  if (block.includes(DEPLOY_FIRST_HEADER)) return "deploy_first_compatible";
  if (block.includes(DEPLOY_THEN_APPLY_HEADER)) return "deploy_first";
  if (declaresAppIndependent(sql)) return "app_independent";
  return null;
}

export function declaresDeployFirst(sql) {
  return orderClass(sql) === "deploy_first_compatible";
}

// Constraint: matched on the whole text, comments included; a false hit only asks for the consent and STOP proofs.
export function touchesSmsOrConsent(sql) {
  return SMS_OR_CONSENT.test(sql);
}

function checkProofs(file, proofs, versions, needSms, fileAt, where) {
  const field = "deploy_first_compatible_proofs";
  const required = needSms ? [...PROOF_KINDS, ...SMS_PROOF_KINDS] : PROOF_KINDS;
  if (proofs === undefined) return `${file}: deploy_before_apply is "deploy_first_compatible", so ${field} must name the tests for ${required.join(", ")}; see ${RECEIPT_DOCS}`;
  if (typeof proofs !== "object" || proofs === null || Array.isArray(proofs)) return `${file}: ${field} must be an object of test-file lists keyed by ${required.join(", ")}`;
  const unknown = Object.keys(proofs).filter((k) => !PROOF_KINDS.includes(k) && !SMS_PROOF_KINDS.includes(k));
  if (unknown.length) return `${file}: ${field} has unknown proof key(s) ${JSON.stringify(unknown)}`;
  const missing = required.filter((k) => !Array.isArray(proofs[k]) || !proofs[k].length);
  if (missing.length) {
    const sms = needSms && missing.some((k) => SMS_PROOF_KINDS.includes(k)) ? "a migration here touches SMS or consent objects, so " : "";
    return `${file}: ${sms}${field} needs a non-empty list for ${missing.join(", ")}`;
  }
  for (const kind of Object.keys(proofs)) {
    const list = proofs[kind];
    if (!Array.isArray(list) || !list.length || list.length > 20) return `${file}: ${field}.${kind} must list 1 to 20 test files`;
    const texts = [];
    for (const p of list) {
      if (typeof p !== "string" || !PROOF_FILE.test(p)) return `${file}: ${field}.${kind}: ${typeof p === "string" ? p.replace(/[^\w./-]/g, "?") : typeof p} is not a test file the runners collect (tests/**/*.test.ts outside tests/db, tests/db/**/*.db.test.ts, or e2e, e2e-mobile, e2e-payment, e2e-google /**/*.spec.ts)`;
      const t = fileAt(p);
      if (t === null || t === undefined) return `${file}: ${field}.${kind}: ${p} does not exist at ${where}`;
      texts.push(t);
    }
    for (const v of versions) {
      if (!texts.some((t) => new RegExp(`(?<![0-9])${v}(?![0-9])`).test(t))) return `${file}: ${field}.${kind} names no test whose content mentions ${v}`;
    }
  }
  return null;
}


export function checkDeployFields(file, receipt, declared, { migrationText, isNew = () => false, isHosted = () => false, baseText = () => null, baseVersionText = () => [], fileAt = () => null }) {
  const mode = receipt.deploy_before_apply;
  const proofs = receipt.deploy_first_compatible_proofs;
  const rollbackOrder = receipt.deploy_first_rollback_order;
  if (!declared.length) {
    if (mode !== undefined || receipt.deploy_before_apply_reason !== undefined || proofs !== undefined || rollbackOrder !== undefined) {
      return { ok: false, reason: `${file}: deploy_before_apply belongs only on a receipt whose migrations are not empty` };
    }
    return { ok: true };
  }
  const why = receipt.deploy_before_apply_reason;
  if ((mode !== "safe" && mode !== "requires_apply_first" && mode !== "deploy_first_compatible" && mode !== "deploy_first") || typeof why !== "string" || !why.trim()) {
    return {
      ok: false,
      reason: `${file}: a receipt with migrations needs deploy_before_apply ("safe", "requires_apply_first", "deploy_first_compatible" or "deploy_first") and deploy_before_apply_reason (one sentence); see ${RECEIPT_DOCS}`,
    };
  }
  if (rollbackOrder !== undefined && mode !== "deploy_first") {
    return { ok: false, reason: `${file}: deploy_first_rollback_order belongs only on a receipt whose deploy_before_apply is "deploy_first"` };
  }
  if (proofs !== undefined && mode !== "deploy_first_compatible") {
    return { ok: false, reason: `${file}: deploy_first_compatible_proofs belongs only on a receipt whose deploy_before_apply is "deploy_first_compatible"` };
  }
  const classOf = new Map(declared.map((m) => [m, orderClass(migrationText(m) ?? "")]));
  const unordered = declared.filter((m) => (versionOf(m) > ORDER_RULE_CUTOFF || isNew(m)) && !isHosted(versionOf(m)) && !classOf.get(m) && migrationText(m) !== null);
  if (unordered.length) {
    return {
      ok: false,
      reason: `${file}: ${unordered.join(", ")} has no ORDER header; every new migration, and every migration above ${ORDER_RULE_CUTOFF}, states its order in its leading comment: "${APPLY_FIRST_HEADER}", "${DEPLOY_FIRST_HEADER}", "${DEPLOY_THEN_APPLY_HEADER}" or "${APP_INDEPENDENT_HEADER}"; see ${RECEIPT_DOCS}`,
    };
  }
  for (const m of declared) {
    const now = classOf.get(m);
    if (now === "apply_first" || migrationText(m) === null) continue;
    const own = baseText(m);
    const bases = own === null || own === undefined ? baseVersionText(versionOf(m)) : [own];
    for (const before of bases) {
      const was = orderClass(before);
      if (was === "apply_first" || ((was === "deploy_first_compatible" || was === "deploy_first") && now !== was)) {
        return { ok: false, reason: `${file}: ${m} already exists at the merge base as ${LABEL[was]} and keeps that order; write a new migration instead; see ${RECEIPT_DOCS}` };
      }
      if ((now === "deploy_first_compatible" || now === "deploy_first") && was !== now) {
        return { ok: false, reason: `${file}: ${m} already exists at the merge base as ${was ? LABEL[was] : "a migration without an ORDER header"}; only a NEW migration can be ${LABEL[now]}` };
      }
    }
  }
  const applyFirst = declared.filter((m) => classOf.get(m) === "apply_first");
  const deployFirst = declared.filter((m) => classOf.get(m) === "deploy_first_compatible");
  const deployThenApply = declared.filter((m) => classOf.get(m) === "deploy_first");
  if (deployThenApply.length && mode !== "deploy_first") {
    return { ok: false, reason: `${file}: ${deployThenApply.join(", ")} is deploy-first, so deploy_before_apply must be "deploy_first" and the receipt states the rollback order; see ${RECEIPT_DOCS}` };
  }
  if (mode === "deploy_first") {
    if (!deployThenApply.length) {
      return { ok: false, reason: `${file}: deploy_before_apply is "deploy_first", so one of its migrations must say so in its header: "${DEPLOY_THEN_APPLY_HEADER}"; see ${RECEIPT_DOCS}` };
    }
    if (applyFirst.length || deployFirst.length) {
      return { ok: false, reason: `${file}: a deploy-first migration ships alone; ${[...applyFirst, ...deployFirst].join(", ")} needs its own PR` };
    }
    const versions = [...new Set(deployThenApply.map(versionOf))].sort();
    const missing = typeof rollbackOrder !== "string" || !ROLLBACK_ORDER.test(rollbackOrder) ? versions : versions.filter((v) => !new RegExp(`(?<![0-9])${v}(?![0-9])`).test(rollbackOrder));
    if (missing.length) {
      return { ok: false, reason: `${file}: deploy_before_apply is "deploy_first", so deploy_first_rollback_order must say that ${missing.join(", ")}'s rollback runs before any application rollback; see ${RECEIPT_DOCS}` };
    }
    return { ok: true };
  }
  if (mode !== "requires_apply_first" && applyFirst.length) {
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
  if (mode === "safe" && deployFirst.length) {
    return {
      ok: false,
      reason: `${file}: ${deployFirst.join(", ")} is deploy-first-compatible, so deploy_before_apply must be "deploy_first_compatible" and the receipt names its proofs; see ${RECEIPT_DOCS}`,
    };
  }
  if (mode === "deploy_first_compatible") {
    if (!deployFirst.length) {
      return { ok: false, reason: `${file}: deploy_before_apply is "deploy_first_compatible", so one of its migrations must say so in its header: "${DEPLOY_FIRST_HEADER}"; see ${RECEIPT_DOCS}` };
    }
    const versions = [...new Set(deployFirst.map(versionOf))].sort();
    const needSms = declared.some((m) => touchesSmsOrConsent(migrationText(m) ?? ""));
    const bad = checkProofs(file, proofs, versions, needSms, fileAt, "the PR head");
    if (bad) return { ok: false, reason: bad };
  }
  return { ok: true };
}
