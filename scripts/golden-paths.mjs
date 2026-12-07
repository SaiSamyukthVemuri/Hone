#!/usr/bin/env node
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const LOCK_PATH = "tests/golden/drift-lock.json";

const sqlFn = (name) => ({ kind: "sql-fn", name });
const sqlCheck = (constraint, table, column = "status") => ({ kind: "sql-check", constraint, table, column });
const tsDecl = (file, name) => ({ kind: "ts-decl", file, name });

export const GOLDEN_PATHS = [
  {
    id: "auth",
    title: "Team member is invited, signs in, accepts, and lands in their studio",
    owners: [
      /^app\/\(auth\)\//,
      /^middleware\.ts$/,
      /^lib\/supabase\/middleware\.ts$/,
      /^lib\/auth\//,
      /^app\/\(app\)\/settings\/team\//,
    ],
    lane: "browser",
    e2e: "e2e/invitation-reconciliation.spec.ts",
    model: "tests/golden/models/auth.model.ts",
    surface: [
      sqlCheck("pending_invitations_status_check", "pending_invitations"),
      sqlFn("reconcile_my_pending_invitation"),
      sqlFn("admin_accept_pending_invitation"),
      sqlFn("link_invited_membership"),
      tsDecl("lib/auth/post-sign-in.ts", "resolvePostSignInDestination"),
      tsDecl("lib/auth/post-sign-in.ts", "sameOriginDestination"),
    ],
    dbWrites: "tests/db/golden-auth-writes.db.test.ts",
    fuzz: "tests/golden/fuzz/auth.fuzz.test.ts",
  },
  {
    id: "public-booking",
    title: "A client books a service or consultation from the public booking page",
    owners: [/^app\/book\//, /^lib\/booking\/(public-slot-range|slots|practitioner-availability|studio-wide-availability|horizon|tz|queries|readiness|referral-source|marketing-consent|new-client-admission[\w-]*)\.ts$/, /^lib\/email\/send-appointment\.ts$/],
    lane: "browser",
    e2e: "e2e/core-memory-loop.spec.ts",
    model: "tests/golden/models/appointment.model.ts",
    surface: [
      sqlCheck("appointments_status_check", "appointments"),
      sqlFn("appointment_transition_allowed"),
      sqlFn("create_public_appointment"),
      sqlFn("create_public_appointment_for_new_client"),
      sqlFn("validate_public_booking_slot"),
    ],
    dbWrites: "tests/db/golden-appointment-writes.db.test.ts",
    fuzz: "tests/golden/fuzz/public-booking.fuzz.test.ts",
  },
  {
    id: "intake",
    title: "A new client completes the intake wizard and the practitioner reviews it",
    owners: [/^app\/intake\//, /^app\/\(app\)\/clients\/\[id\]\/intake\//, /^lib\/intake\//, /^lib\/dashboard\/(intakes-awaiting-review|today-intake)\.ts$/],
    lane: "browser",
    e2e: "e2e/intake-identity-journey.spec.ts",
    model: "tests/golden/models/intake.model.ts",
    surface: [
      sqlCheck("client_intake_forms_status_check", "client_intake_forms"),
      sqlFn("write_intake_revision"),
      sqlFn("enforce_intake_terminal_immutability"),
    ],
    dbWrites: "tests/db/golden-intake-writes.db.test.ts",
    fuzz: "tests/golden/fuzz/intake.fuzz.test.ts",
  },
  {
    id: "treatment-memory",
    title: "Core loop: chart a visit, complete it, and see that memory before the next visit",
    owners: [
      /^app\/\(app\)\/clients\/\[id\]\/sessions\//,
      /^app\/\(app\)\/calendar\/actions\.ts$/,
      /^app\/\(app\)\/dashboard\/prep-memory-read\.ts$/,
      /^lib\/sessions\/(last-treatment-loader|appointment-prep-memory|previous-visit-note|point-of-care-memory|finish-appointment|area-validation)\.ts$/,
      /^components\/(appointment\/mark-complete-control|appointment-prep-memory-card|last-treatment-memory-card)\.tsx$/,
    ],
    lane: "browser",
    e2e: "e2e/core-memory-loop.spec.ts",
    model: "tests/golden/models/appointment.model.ts",
    surface: [
      sqlFn("appointment_transition_allowed"),
      sqlFn("mark_appointment_complete"),
      sqlFn("start_session"),
      sqlFn("create_block_with_initial_setup_and_identity"),
      sqlFn("update_block_with_entry"),
    ],
    dbWrites: "tests/db/golden-appointment-writes.db.test.ts",
    fuzz: "tests/golden/fuzz/treatment-memory.fuzz.test.ts",
  },
  {
    id: "self-manage",
    title: "A client cancels or reschedules from the link in their email",
    owners: [/^app\/(cancel|reschedule|manage)\//, /^lib\/booking\/(appointment-token|tokens|cancellation-reasons|client-self-service-[\w-]+|free-consult-reschedule-policy)\.ts$/, /^lib\/rate-limit\/public\.ts$/],
    lane: "browser",
    e2e: "e2e/public-reschedule-v2.spec.ts",
    model: "tests/golden/models/appointment.model.ts",
    surface: [
      sqlFn("appointment_transition_allowed"),
      sqlFn("public_cancel_appointment_with_token"),
      sqlFn("reschedule_appointment_v3"),
      tsDecl("lib/booking/appointment-token.ts", "hashAppointmentToken"),
      tsDecl("lib/booking/appointment-token.ts", "generateAppointmentToken"),
    ],
    dbWrites: "tests/db/golden-appointment-writes.db.test.ts",
    fuzz: "tests/golden/fuzz/self-manage.fuzz.test.ts",
  },
  {
    id: "portal",
    title: "A client opens the portal from a magic link, signs forms and replies to messages",
    owners: [/^app\/portal\/(?!payment-method)/, /^lib\/portal\//, /^lib\/consent\//, /^lib\/portal-messages\//],
    lane: "browser",
    e2e: "e2e/portal-rollout.spec.ts",
    model: "tests/golden/models/portal.model.ts",
    surface: [
      tsDecl("app/portal/verify/[token]/actions.ts", "verifyPortalMagicLinkAction"),
      tsDecl("lib/portal/magic-link.ts", "issuePortalMagicLink"),
      tsDecl("lib/consent/sign-consent-form.ts", "recordConsentSignature"),
    ],
    dbWrites: null,
    fuzz: "tests/golden/fuzz/portal.fuzz.test.ts",
  },
  {
    id: "billing",
    title: "A card is saved and the owner charges, records and refunds a visit payment",
    owners: [/^lib\/billing\//, /^lib\/stripe\//, /^lib\/payment-methods\//, /^lib\/payments\//, /^app\/api\/stripe\//, /^app\/portal\/payment-method-actions\.ts$/, /^app\/\(app\)\/visit-payment-actions\.ts$/, /payment-actions\.ts$/, /manual-fee-actions\.ts$/],
    lane: "payment",
    e2e: "e2e-payment/quick-checkout-payment.spec.ts",
    model: "tests/golden/models/billing.model.ts",
    surface: [
      sqlCheck("payment_charge_attempts_status_check", "payment_charge_attempts"),
      sqlFn("claim_session_payment_charge_attempt"),
      sqlFn("reconcile_bound_payment_event"),
      tsDecl("lib/billing/live-charge-reason-allowlist.ts", "isChargeReasonAllowedInLive"),
    ],
    dbWrites: "tests/db/golden-billing-writes.db.test.ts",
    fuzz: "tests/golden/fuzz/billing.fuzz.test.ts",
  },
  {
    id: "waitlist",
    title: "A new client joins the waitlist, is invited, and books from the invitation",
    owners: [/^lib\/waitlist\//, /^lib\/booking\/waitlist-[\w-]+\.ts$/, /^app\/invitation\//, /^app\/book\/\[slug\]\/waitlist-actions\.ts$/, /^app\/\(app\)\/settings\/waitlist\//],
    lane: "browser",
    e2e: "e2e/new-client-waitlist.spec.ts",
    model: "tests/golden/models/waitlist.model.ts",
    surface: [
      sqlCheck("new_client_waitlist_entries_status_check", "new_client_waitlist_entries"),
      sqlFn("issue_scoped_new_client_waitlist_invitation"),
      sqlFn("redeem_new_client_waitlist_invitation_verified"),
      sqlFn("replace_waitlist_invitation"),
      sqlFn("redeem_and_book_waitlist_invitation"),
    ],
    dbWrites: null,
    fuzz: "tests/golden/fuzz/waitlist.fuzz.test.ts",
  },
];

export const CONCEPT_OWNERS = [
  { name: "resolvePostSignInDestination", owner: "lib/auth/post-sign-in.ts" },
  { name: "sameOriginDestination", owner: "lib/auth/post-sign-in.ts" },
  { name: "generateAppointmentToken", owner: "lib/booking/appointment-token.ts" },
  { name: "hashAppointmentToken", owner: "lib/booking/appointment-token.ts" },
  { name: "IntakeStatus", owner: "lib/types/database.ts", retired: ["IntakeLifecycleStatus", "IntakeStatusValue"] },
  { name: "issuePortalMagicLink", owner: "lib/portal/magic-link.ts" },
  { name: "timingSafeHashEqual", owner: "lib/portal/tokens.ts" },
  { name: "recordConsentSignature", owner: "lib/consent/sign-consent-form.ts" },
  { name: "isChargeReasonAllowedInLive", owner: "lib/billing/live-charge-reason-allowlist.ts" },
  {
    name: "clientIpFromHeaders",
    owner: "lib/rate-limit/public.ts",
    // Constraint: these read x-forwarded-for first; moving them changes the stored sign-in IP fingerprint.
    recorded: ["app/portal/login/actions.ts", "app/portal/consent-actions.ts"],
  },
];

export function goldenPathsFor(files, { paths = GOLDEN_PATHS, codeOnly = false, root = REPO_ROOT } = {}) {
  const list = (files ?? []).map((f) => f.trim()).filter(Boolean);
  const migrationText = new Map();
  const sqlOf = (f) => {
    if (!migrationText.has(f)) {
      const abs = path.join(root, f);
      migrationText.set(f, existsSync(abs) ? stripSqlComments(readFileSync(abs, "utf8")) : "");
    }
    return migrationText.get(f);
  };
  const touchesSql = (f, a) => {
    if (!/^supabase\/migrations\/.+\.sql$/.test(f)) return false;
    const sql = sqlOf(f);
    if (a.kind === "sql-fn") return new RegExp(`function\\s+public\\.${a.name}\\s*\\(`, "i").test(sql);
    if (a.kind === "sql-check") return sql.includes(a.constraint) || new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${a.table}\\b`, "i").test(sql);
    return false;
  };
  const hit = new Set();
  for (const p of paths) {
    const proofs = codeOnly ? [] : [p.e2e, p.model, p.dbWrites, p.fuzz].filter(Boolean);
    const surfaceFiles = p.surface.filter((a) => a.kind === "ts-decl").map((a) => a.file);
    const touched = (f) => p.owners.some((re) => re.test(f)) || proofs.includes(f) || surfaceFiles.includes(f) || p.surface.some((a) => touchesSql(f, a));
    if (list.some(touched)) hit.add(p.id);
  }
  return [...hit].sort();
}

const migrationFiles = (root) =>
  readdirSync(path.join(root, "supabase/migrations"))
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort()
    .map((f) => path.join("supabase/migrations", f));

const stripSqlComments = (sql) => sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
const squash = (s) => s.replace(/\s+/g, " ").trim();

function balanced(text, openIdx) {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return text.slice(openIdx + 1, i);
  }
  return null;
}

export function latestSqlFunction(name, root = REPO_ROOT) {
  let found = null;
  const head = new RegExp(`create\\s+(?:or\\s+replace\\s+)?function\\s+public\\.${name}\\s*\\(`, "gi");
  for (const rel of migrationFiles(root)) {
    const sql = stripSqlComments(readFileSync(path.join(root, rel), "utf8"));
    for (const m of sql.matchAll(head)) {
      const rest = sql.slice(m.index);
      const tag = /\bas\s+(\$\w*\$)/i.exec(rest);
      if (!tag) continue;
      const end = rest.indexOf(tag[1], tag.index + tag[0].length);
      if (end < 0) continue;
      found = { file: rel, text: rest.slice(0, end + tag[1].length) };
    }
  }
  return found;
}

export function latestCheckValues({ constraint, table, column }, root = REPO_ROOT) {
  let found = null;
  const named = new RegExp(`add\\s+constraint\\s+${constraint}\\s+check\\s*\\(`, "gi");
  const create = new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?(?:public\\.)?${table}\\s*\\(`, "gi");
  const inline = new RegExp(`\\b${column}\\s+text\\b[^,]*?\\bcheck\\s*\\(`, "i");
  for (const rel of migrationFiles(root)) {
    const sql = stripSqlComments(readFileSync(path.join(root, rel), "utf8"));
    const events = [];
    for (const m of sql.matchAll(create)) {
      const body = balanced(sql, m.index + m[0].length - 1);
      const c = body && inline.exec(body);
      if (c) events.push({ at: m.index, expr: balanced(body, c.index + c[0].length - 1) });
    }
    for (const m of sql.matchAll(named)) events.push({ at: m.index, expr: balanced(sql, m.index + m[0].length - 1) });
    for (const e of events.sort((a, b) => a.at - b.at)) {
      if (e.expr) found = { file: rel, values: [...e.expr.matchAll(/'([^']*)'/g)].map((x) => x[1]).sort() };
    }
  }
  return found;
}

let ts;
async function typescript() {
  ts ??= (await import("typescript")).default;
  return ts;
}

export async function tsDeclaration(file, name, root = REPO_ROOT) {
  const t = await typescript();
  const abs = path.join(root, file);
  if (!existsSync(abs)) return null;
  const src = t.createSourceFile(file, readFileSync(abs, "utf8"), t.ScriptTarget.Latest, true, file.endsWith("x") ? t.ScriptKind.TSX : t.ScriptKind.TS);
  const printer = t.createPrinter({ removeComments: true });
  for (const st of src.statements) {
    const names = t.isVariableStatement(st) ? st.declarationList.declarations.map((d) => d.name.getText(src)) : [st.name?.getText(src)];
    if (names.includes(name)) return printer.printNode(t.EmitHint.Unspecified, st, src);
  }
  return null;
}

export async function resolveAnchor(anchor, root = REPO_ROOT) {
  if (anchor.kind === "sql-fn") {
    // Constraint: a function a later migration dropped still has a create statement on disk.
    const snapshot = JSON.parse(readFileSync(path.join(root, "supabase/schema-snapshot.json"), "utf8"));
    if (!snapshot.public.functions.includes(anchor.name)) return null;
    const f = latestSqlFunction(anchor.name, root);
    return f && { where: f.file, text: squash(f.text) };
  }
  if (anchor.kind === "sql-check") {
    const c = latestCheckValues(anchor, root);
    return c && c.values.length > 0 && { where: c.file, text: c.values.join(",") };
  }
  if (anchor.kind === "ts-decl") {
    const d = await tsDeclaration(anchor.file, anchor.name, root);
    return d && { where: anchor.file, text: squash(d) };
  }
  throw new Error(`unknown anchor kind ${anchor.kind}`);
}

export const anchorLabel = (a) => (a.kind === "ts-decl" ? `${a.file}#${a.name}` : a.kind === "sql-fn" ? `sql:${a.name}` : `check:${a.constraint}`);
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 16);

export function modelHash(p, root = REPO_ROOT) {
  return sha(readFileSync(path.join(root, p.model), "utf8"));
}

export async function surfaceOf(p, root = REPO_ROOT) {
  const anchors = {};
  const missing = [];
  for (const a of p.surface) {
    const r = await resolveAnchor(a, root);
    if (!r) missing.push(anchorLabel(a));
    else anchors[anchorLabel(a)] = sha(r.text);
  }
  return { anchors, missing };
}

export function readLock(root = REPO_ROOT) {
  const abs = path.join(root, LOCK_PATH);
  return existsSync(abs) ? JSON.parse(readFileSync(abs, "utf8")) : { paths: {} };
}

export async function driftProblems(root = REPO_ROOT) {
  const lock = readLock(root);
  const problems = [];
  for (const p of GOLDEN_PATHS) {
    const { anchors, missing } = await surfaceOf(p, root);
    for (const m of missing) problems.push(`[${p.id}] modeled anchor ${m} no longer resolves. FIX: point the anchor in scripts/golden-paths.mjs at the code that now owns it, update ${p.model}, then run npm run golden:lock`);
    const rec = lock.paths[p.id];
    if (!rec) {
      problems.push(`[${p.id}] has no drift-lock entry. FIX: run npm run golden:lock and commit ${LOCK_PATH}`);
      continue;
    }
    const changed = Object.keys({ ...anchors, ...rec.anchors }).filter((k) => anchors[k] !== rec.anchors[k] && !missing.includes(k));
    if (changed.length === 0) continue;
    if (modelHash(p, root) === rec.model) {
      problems.push(`[${p.id}] modeled code changed with no spec update: ${changed.join(", ")}. FIX: update ${p.model} so it describes the new behaviour (its must-fail mutants and conformance test must still pass), then run npm run golden:lock`);
    } else {
      problems.push(`[${p.id}] model and modeled code both changed but the lock was not re-recorded: ${changed.join(", ")}. FIX: run npm run golden:lock and commit ${LOCK_PATH}`);
    }
  }
  return problems;
}

export async function writeLock(root = REPO_ROOT) {
  const lock = readLock(root);
  const refused = [];
  const next = { $comment: "Generated by `npm run golden:lock`. Do not hand-edit: ADR golden-0003.", paths: {} };
  for (const p of GOLDEN_PATHS) {
    const { anchors, missing } = await surfaceOf(p, root);
    if (missing.length > 0) {
      refused.push(`[${p.id}] unresolved anchors: ${missing.join(", ")}`);
      continue;
    }
    const model = modelHash(p, root);
    const rec = lock.paths[p.id];
    const moved = rec && Object.keys({ ...anchors, ...rec.anchors }).some((k) => anchors[k] !== rec.anchors[k]);
    if (moved && rec.model === model) {
      refused.push(`[${p.id}] modeled code changed but ${p.model} did not. FIX: update the model first`);
      next.paths[p.id] = rec;
      continue;
    }
    next.paths[p.id] = { model, anchors };
  }
  writeFileSync(path.join(root, LOCK_PATH), `${JSON.stringify(next, null, 2)}\n`);
  return refused;
}

if (process.argv[1] && process.argv[1].endsWith("golden-paths.mjs")) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "paths") {
    console.log(JSON.stringify(goldenPathsFor(rest)));
  } else if (cmd === "lock") {
    const refused = await writeLock();
    for (const r of refused) console.error(r);
    process.exit(refused.length ? 1 : 0);
  } else if (cmd === "check" || cmd === undefined) {
    const problems = await driftProblems();
    for (const pr of problems) console.error(pr);
    if (problems.length === 0) console.log(`golden paths: ${GOLDEN_PATHS.length} locked, no drift`);
    process.exit(problems.length ? 1 : 0);
  } else {
    console.error("usage: node scripts/golden-paths.mjs [check|lock|paths <files..>]");
    process.exit(2);
  }
}
