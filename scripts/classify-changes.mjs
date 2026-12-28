#!/usr/bin/env node

import { readFileSync, readdirSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { selectBrowserGroups, VITEST_TEST_FILE } from "./browser-groups.mjs";
import { DOCS, isDocsPath } from "./docs-paths.mjs";
import { scanTestDependencies } from "./test-dependencies.mjs";
import { dbHelperReach, forwardClosure, reverseClosure } from "./import-graph.mjs";

const FULL_MATRIX = [
  /^package\.json$/,
  /^package-lock\.json$/,
  /^tsconfig(\.[\w.-]+)?\.json$/,
  /^next\.config\.[cm]?[jt]s$/,
  /^middleware\.[cm]?[jt]s$/,
  /^vitest(\.[\w.-]+)?\.config\.[cm]?[jt]s$/,
  /^playwright(\.[\w.-]+)?\.config\.[cm]?[jt]s$/,
  /^lib\/supabase\//,
  /^lib\/env\//,
  /^e2e\/helpers\//,
];

const RULES = [
  {
    key: "database",
    patterns: [
      /^supabase\/migrations\//,
      /^supabase\/.*\.sql$/,
      /^tests\/db\//,
      /^tests\/migrations\//,
      /^scripts\/migration-state\.mjs$/,
      /^scripts\/check-migration-extension/,
      /^scripts\/check-fresh-managed/,
      /^lib\/export\/resource-registry\.ts$/,
      /^lib\/types\/database\.ts$/,
      /^scripts\/check-db-types\.mjs$/,
    ],
  },
  { key: "security", patterns: [/^tests\/security\//, /^lib\/security\//, /^lib\/observability\//, /^scripts\/check-.*gates/] },
  { key: "payment", patterns: [/payment/i, /stripe/i, /checkout/i, /manual-fee/i, /^lib\/billing\//, /^e2e-payment\//, /^playwright\.payment\.config/, /^app\/\(app\)\/dashboard\/visit-actions\.tsx$/] },
  { key: "google_calendar", patterns: [/google[-_]?calendar/i, /^lib\/google-calendar\//, /^e2e-google\//, /^playwright\.google\.config/, /^app\/api\/cron\/calendar/] },
  { key: "mobile", patterns: [/^e2e-mobile\//, /^playwright\.mobile\.config/, /mobile/i, /responsive/i] },
  { key: "ci_workflows", patterns: [/^\.github\/workflows\//, /^scripts\/classify-changes\.mjs$/, /^scripts\/test-dependencies\.mjs$/, /^scripts\/import-graph\.mjs$/, /^scripts\/browser-groups\.mjs$/, /^scripts\/docs-paths\.mjs$/, /^scripts\/verify-prepush\.mjs$/, /^tests\/ci\/(?!.*\.test\.ts$)/] },
  { key: "browser_core", patterns: [/^e2e\//, /^app\//, /^components\//, /^playwright\.config/] },
  { key: "application", patterns: [/^app\//, /^components\//, /^lib\//, /^hooks\//, /^types\//, /\.tsx?$/] },
];

const TIER_RULES = [
  { tier: "T3", reason: "database migration or DB test surface changed", lane: "database" },
  { tier: "T3", reason: "security or privilege boundary path changed", lane: "security" },
  {
    tier: "T3",
    reason: "payment authority path changed",
    patterns: [
      /^lib\/billing\//,
      /^lib\/stripe\//,
      /^app\/api\/stripe\//,
      /^e2e-payment\//,
      /^tests\/lib\/billing\//,
      /^playwright\.payment\.config\./,
      /(billing|checkout|charge|refund|payout|manual-fee|payment)[^/]*-actions\.ts$/i,
    ],
  },
  {
    tier: "T3",
    reason: "authentication or tenancy boundary path changed",
    patterns: [/^app\/\(auth\)\//, /^app\/admin\//, /^middleware\.[cm]?[jt]s$/, /^lib\/supabase\//, /^lib\/admin\.ts$/],
  },
  {
    tier: "T3",
    reason: "public or token-authenticated route changed",
    patterns: [
      /^app\/(book|cancel|reschedule|manage|portal|intake|calendar-feed)\//,
      /^lib\/(portal|intake|calendar-feed)\//,
    ],
  },
  {
    tier: "T3",
    reason: "sensitive-data handling path changed",
    patterns: [/^lib\/(audit|record-keeping|export|rate-limit)\//],
  },
  {
    tier: "T2",
    reason: "business workflow path changed",
    patterns: [
      /^lib\/(booking|calendar|sessions|treatment-plans|treatment-time|clinical-notes|consent|clients|onboarding|import|conversion)\//,
      /^app\/\(app\)\/calendar\//,
    ],
  },
  {
    tier: "T2",
    reason: "external integration or messaging path changed",
    lane: "google_calendar",
    patterns: [/^lib\/(notifications|email|sms|portal-messages)\//, /^app\/api\/twilio\//],
  },
  { tier: "T2", reason: "background job or scheduled task changed", patterns: [/^lib\/cron\//, /^app\/api\/cron\//] },
  {
    tier: "T2",
    reason: "server API or server action boundary changed",
    patterns: [/^app\/api\//, /^app\/actions\//, /-actions\.ts$/, /^app\/.*\/actions\.ts$/],
  },
  { tier: "T2", reason: "CI or build control system changed", lane: "ci_workflows" },
  { tier: "T2", reason: "shared build or runtime configuration changed", patterns: FULL_MATRIX },
];

const TIER_ORDER = ["T0", "T1", "T2", "T3"];

export const highestTier = (tiers) =>
  tiers.reduce((a, t) => (TIER_ORDER.indexOf(t) > TIER_ORDER.indexOf(a) ? t : a), "T1");

const match = (file, patterns) => patterns.some((re) => re.test(file));

function baselineRisk(list, lanes, docsOnly) {
  if (list.length === 0) {
    return { baselineRiskTier: "T3", riskReasons: ["no detectable diff: failing safe to the highest tier"] };
  }
  if (docsOnly) return { baselineRiskTier: "T0", riskReasons: ["documentation and non-runtime files only"] };

  const hits = TIER_RULES.filter(
    (r) => (r.lane && lanes[r.lane]) || (r.patterns && list.some((f) => match(f, r.patterns))),
  );
  if (hits.length === 0) {
    return {
      baselineRiskTier: "T1",
      riskReasons: ["application or interface code with no higher-risk path signal"],
    };
  }
  const tier = highestTier(hits.map((h) => h.tier));
  return { baselineRiskTier: tier, riskReasons: hits.filter((h) => h.tier === tier).map((h) => h.reason) };
}

export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

const scans = new Map();
export function dependenciesFor(root = REPO_ROOT) {
  if (!scans.has(root)) scans.set(root, scanTestDependencies(root, isDocsPath));
  return scans.get(root);
}

export { isDocsPath };

export const RECEIPT_CHECK_TEST = "tests/ci/pr-release-receipt.test.ts";

export function classify(files, deps = dependenciesFor()) {
  const list = (files ?? []).map((f) => f.trim()).filter(Boolean);
  const dbDeps = deps?.db ?? {};
  const dbDirs = deps?.dbDirs ?? {};
  const docReaders = deps?.docReaders ?? {};
  const docReaderDirs = deps?.docReaderDirs ?? {};
  const docWildcard = deps?.docWildcard ?? [];
  const underDirs = (dirs, f) => Object.keys(dirs).filter((d) => f.startsWith(`${d}/`)).flatMap((d) => dirs[d]);

  const out = {
    docs_only: false,
    application: false,
    database: false,
    security: false,
    payment: false,
    google_calendar: false,
    browser_core: false,
    mobile: false,
    ci_workflows: false,
    full_matrix_required: false,
    storage_photos: false,
    webkit_surface: false,
    docs_consistency: false,
    docs_reader_tests: [],
    changed_file_count: list.length,
    baselineRiskTier: "T3",
    riskReasons: [],
  };

  if (list.length === 0) {
    out.full_matrix_required = true;
    Object.assign(out, laneSurfaces(list, true, {}));
    Object.assign(out, baselineRisk(list, {}, false));
    return out;
  }

  for (const rule of RULES) {
    if (list.some((f) => match(f, rule.patterns))) out[rule.key] = true;
  }

  const rawLanes = { ...out };

  if (list.some((f) => Object.hasOwn(dbDeps, f) || underDirs(dbDirs, f).length > 0)) out.database = true;

  const readers = new Set(
    list.flatMap((f) => [
      ...(Object.hasOwn(docReaders, f) ? docReaders[f] : []),
      ...(isDocsPath(f) ? [...underDirs(docReaderDirs, f), ...docWildcard] : []),
    ]),
  );
  out.docs_only = list.every((f) => match(f, DOCS));

  if (out.docs_only) readers.add(RECEIPT_CHECK_TEST);
  out.docs_consistency = readers.size > 0;
  out.docs_reader_tests = [...readers].sort();
  Object.assign(out, baselineRisk(list, rawLanes, out.docs_only));
  if (out.docs_only) {
    for (const k of ["application", "database", "security", "payment", "google_calendar", "browser_core", "mobile", "ci_workflows"]) {
      out[k] = false;
    }
    return out;
  }

  if (list.some((f) => match(f, FULL_MATRIX))) out.full_matrix_required = true;

  for (const f of list.filter((x) => x.startsWith("tests/db/helpers/"))) {
    const reach = dbHelperReach(REPO_ROOT, f);
    if (!reach.provable) out.full_matrix_required = true;
    else {
      out.database = true;
      for (const lane of reach.lanes) out[lane] = true;
    }
  }

  if (out.ci_workflows) out.full_matrix_required = true;

  if (out.full_matrix_required) {
    for (const k of ["application", "database", "security", "payment", "google_calendar", "browser_core", "mobile"]) {
      out[k] = true;
    }
  }
  Object.assign(out, laneSurfaces(list, out.full_matrix_required, dbDeps));
  return out;
}

export const STORAGE_DB_TEST = "tests/db/treatment-image-signed-url-route.db.test.ts";
const STORAGE_PATHS = [/^lib\/images\//, /^lib\/storage\//, /storage/i, /treatment-image/i, /photo/i, /^supabase\/config\.toml$/];
const STORAGE_SQL = /storage\.|\bbucket|treatment_image|photo|signed/i;
export const WEBKIT_PAYMENT_SEEDS = ["components/quick-checkout-modal.tsx", "app/(app)/quick-checkout-actions.ts", "e2e-payment/quick-checkout-payment.spec.ts"];
const WEBKIT_PATHS = [/quick-checkout/i, /^e2e-payment\//, /^playwright\.payment\.config/, /^tests\/db\/helpers\/payment-seed/];
const WEBKIT_SQL = /payment|checkout|invoice|charge|receipt/i;

function migrationText(f) {
  try {
    return readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
  } catch {
    return null;
  }
}

const FN_DEF = /create\s+(?:or\s+replace\s+)?function\s+public\.(\w+)\s*\([\s\S]*?\$(\w*)\$([\s\S]*?)\$\2\$/gi;
const refsIn = (text) => ({
  fns: [...text.matchAll(/\bpublic\.(\w+)\s*\(/g)].map((m) => m[1]),
  tables: [...text.matchAll(/\b(?:from|join)\s+(?:only\s+)?public\.(\w+)/gi)].map((m) => m[1]),
});
let storageDepsCache = new Map();
export function storagePolicyDeps(root) {
  if (storageDepsCache.has(root)) return storageDepsCache.get(root);
  const dir = path.join(root, "supabase/migrations");
  const fnBody = new Map();
  const policies = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    const t = readFileSync(path.join(dir, f), "utf8");
    for (const m of t.matchAll(FN_DEF)) fnBody.set(m[1], m[3]);
    if (STORAGE_SQL.test(t)) for (const m of t.matchAll(/create\s+policy\s[\s\S]*?;/gi)) policies.push(m[0]);
  }
  const fns = new Set();
  const tables = new Set();
  let frontier = [];
  for (const body of policies) {
    const r = refsIn(body);
    r.fns.forEach((n) => frontier.push(n));
    r.tables.forEach((n) => tables.add(n));
  }
  for (let depth = 0; depth < 2 && frontier.length; depth++) {
    const next = [];
    for (const n of frontier) {
      if (fns.has(n)) continue;
      fns.add(n);
      if (!fnBody.has(n)) continue;
      const r = refsIn(fnBody.get(n));
      r.tables.forEach((x) => tables.add(x));
      r.fns.forEach((x) => next.push(x));
    }
    frontier = next;
  }
  const out = { fns: [...fns].sort(), tables: [...tables].sort() };
  storageDepsCache.set(root, out);
  return out;
}
export function touchesStorageDeps(text, deps) {
  const fnNames = deps.fns.join("|");
  const tbNames = deps.tables.join("|");
  const res = [];
  if (fnNames) {
    res.push(new RegExp(`(?:create(?:\\s+or\\s+replace)?|drop|alter)\\s+function\\s+(?:if\\s+exists\\s+)?(?:public\\.)?(?:${fnNames})\\b`, "i"));
    res.push(new RegExp(`\\b(?:grant|revoke)\\b[^;]*?\\bon\\s+function\\s+(?:public\\.)?(?:${fnNames})\\b`, "i"));
  }
  if (tbNames) {
    res.push(new RegExp(`(?:create|drop|alter)\\s+table\\s+(?:if\\s+(?:not\\s+)?exists\\s+)?(?:only\\s+)?(?:public\\.)?(?:${tbNames})\\b`, "i"));
    res.push(new RegExp(`\\b(?:grant|revoke)\\b[^;]*?\\bon\\s+(?:table\\s+)?(?:public\\.)?(?:${tbNames})\\b`, "i"));
    res.push(new RegExp(`(?:create(?:\\s+constraint)?|alter|drop)\\s+(?:policy|trigger)\\b[^;]*?\\bon\\s+(?:only\\s+)?(?:public\\.)?(?:${tbNames})\\b`, "i"));
  }
  return res.some((re) => re.test(text));
}

const closureCache = new Map();
function surfaceClosures(root) {
  if (closureCache.has(root)) return closureCache.get(root);
  const out = {
    storageClosure: forwardClosure(root, [STORAGE_DB_TEST]),
    webkitClosure: new Set([...forwardClosure(root, WEBKIT_PAYMENT_SEEDS), ...reverseClosure(root, WEBKIT_PAYMENT_SEEDS)]),
  };
  closureCache.set(root, out);
  return out;
}

function laneSurfaces(list, full, dbDeps) {
  if (full) return { storage_photos: true, webkit_surface: true };
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { storageClosure, webkitClosure } = surfaceClosures(root);
  const isMigration = (f) => /^supabase\/migrations\/.*\.sql$/.test(f);
  const storage = list.some((f) => {
    if (STORAGE_PATHS.some((re) => re.test(f)) || storageClosure.has(f) || (dbDeps[f] ?? []).includes?.(STORAGE_DB_TEST)) return true;
    if (!isMigration(f)) return false;
    const t = migrationText(f);
    return t === null || STORAGE_SQL.test(t) || touchesStorageDeps(t, storagePolicyDeps(root));
  });
  const webkit = list.some((f) => {
    if (WEBKIT_PATHS.some((re) => re.test(f)) || webkitClosure.has(f)) return true;
    if (!isMigration(f)) return false;
    const t = migrationText(f);
    return t === null || WEBKIT_SQL.test(t);
  });
  return { storage_photos: storage, webkit_surface: webkit };
}

export function releaseCandidate(ref, labelled = false) {
  return labelled || /^(?:release|releases|rc)(?:$|[-_/])/i.test(ref ?? "");
}

function knownImpact(file) {
  if (isDocsPath(file) || VITEST_TEST_FILE.test(file)) return true;
  if (!/^(?:app|components|hooks|lib|e2e)\//.test(file)) return false;
  if (/(?:^|\/)(?:generated|__generated__)(?:\/|\.)|\.generated\.|\.d\.ts$|\.config\./.test(file)) return false;
  if (!/\.tsx?$/.test(file)) return false;
  const result = selectBrowserGroups([file]);
  return !result.extended && result.groups.length > 0;
}

export function verificationScope(files, release = false) {
  const list = files.filter(f => f.length > 0);
  const raw = classify(list);
  const reason = release ? "release candidate" :
    raw.baselineRiskTier === "T3" ? "T3 risk" :
    raw.full_matrix_required ? "shared infrastructure" :
    !list.every(knownImpact) ? "unresolved impact" : null;
  if (!reason) return raw;
  return {
    ...raw, docs_only: false, full_matrix_required: true, full_matrix_reason: reason,
    storage_photos: true, webkit_surface: true,
  };
}

function parseArgs(argv) {
  const i = argv.indexOf("--files-from");
  if (i !== -1) return readFileSync(argv[i + 1], "utf8").split("\n");
  const j = argv.indexOf("--files");
  if (j !== -1) return argv[j + 1].split(",");
  return readFileSync(0, "utf8").split("\n");
}

if (process.argv[1] && process.argv[1].endsWith("classify-changes.mjs")) {
  const files = parseArgs(process.argv);
  const release = releaseCandidate(process.env.GITHUB_HEAD_REF || process.env.GITHUB_REF_NAME,
    process.env.HONE_RELEASE_CANDIDATE === "true" || process.argv.includes("--release"));
  const result = process.argv.includes("--verification") ? verificationScope(files, release) : classify(files);
  const render = (v) => (Array.isArray(v) ? v.join("; ") : String(v)).replace(/\n/g, " ");
  const lines = Object.entries(result).map(([k, v]) => `${k}=${render(v)}`);
  if (process.argv.includes("--github-output") && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, lines.join("\n") + "\n");
  }
  console.log(lines.join("\n"));
}
