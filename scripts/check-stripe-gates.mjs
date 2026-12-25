#!/usr/bin/env node

import { readdirSync, readFileSync, statSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const REPO_ROOT = process.cwd();
const SCRIPT_PATH = realpathSync(fileURLToPath(import.meta.url));

const SCAN_ROOTS = [
  "app",
  "lib",
  "components",
  "middleware.ts",
  "next.config.ts",
];

const INCLUDE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx"]);

const TEST_FILE_PATTERN = /\.(test|spec)\.(ts|tsx|js|jsx)$/;

const ALWAYS_EXCLUDED_DIRECTORIES = new Set([
  "node_modules",
  ".next",
  ".git",
  ".github",
  "coverage",
  "docs",
  "tests",
  "supabase",
  "scripts",
]);

const RULES = [
  {
    name: "paymentIntents.create",
    pattern: /paymentIntents\.create/g,
    allowlist: [
      "lib/billing/session-payment-charge.ts",
    ],
    exactly: 1,
  },
  {
    name: "paymentIntents.cancel",
    pattern: /paymentIntents\.cancel/g,
    allowlist: [
      "lib/billing/session-payment-charge.ts",
    ],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "charges.create",
    pattern: /charges\.create/g,
    allowlist: [],
    exactly: 0,
  },
  {
    name: "refunds.create",
    pattern: /refunds\.create/g,
    allowlist: [
      "lib/billing/payment-refund.ts",
      "lib/billing/payment-partial-refund.ts",
    ],
    exactly: 2,
  },
  {
    name: "applicationFees.createRefund",
    pattern: /applicationFees\.createRefund/g,
    allowlist: ["lib/billing/platform-fee-settlement.ts"],
    exactly: 1,
  },
  {
    // Constraint: one place sends it; the test fakes only answer with it, as Stripe does.
    name: "application fee on a charge",
    pattern: /application_fee_(?:amount|percent):/g,
    allowlist: ["lib/billing/session-payment-charge.ts", "lib/stripe/e2e-fake-deposits.ts", "lib/stripe/e2e-fake-stripe.ts"],
    exactly: 3,
  },
  {
    name: "subscriptions.update",
    pattern: /\bsubscriptions\.update\b/g,
    allowlist: ["lib/subscriptions/billing-client.ts"],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "subscriptions.cancel",
    pattern: /\bsubscriptions\.cancel\b/g,
    allowlist: [],
    exactly: 0,
    stripComments: true,
  },
  {
    name: "billingPortal.sessions.create",
    pattern: /billingPortal\.sessions\.create\b/g,
    allowlist: ["lib/subscriptions/billing-client.ts"],
    exactly: 1,
  },
  {
    name: "checkout.sessions reads",
    pattern: /checkout\.sessions\.(?:list|retrieve)\s*\(/g,
    allowlist: ["lib/subscriptions/billing-client.ts"],
    exactly: 3,
  },
  {
    // Constraint: closes a payment page that is still open at an old price; it can never charge.
    name: "checkout.sessions.expire",
    pattern: /checkout\.sessions\.expire\s*\(/g,
    allowlist: ["lib/subscriptions/billing-client.ts"],
    exactly: 2,
    stripComments: true,
  },
  {
    name: "checkout.sessions",
    pattern: /checkout\.sessions(?!\.(?:list|retrieve|expire)\s*\()/g,
    allowlist: [
      "lib/subscriptions/billing-client.ts",
    ],
    exactly: 1,
  },
  {
    name: "new Stripe(",
    pattern: /new\s+Stripe\s*\(/g,
    allowlist: ["lib/stripe/server.ts", "lib/subscriptions/billing-client.ts"],
    exactly: 2,
    stripComments: true,
  },
  {
    name: "customers.create",
    pattern: /customers\.create/g,
    allowlist: [
      "lib/stripe/setup-intent.ts",
      "lib/subscriptions/billing-client.ts",
    ],
    exactly: 2,
    stripComments: true,
  },
  {
    name: "testClocks.create",
    pattern: /\btestClocks\.create\b/g,
    allowlist: ["lib/subscriptions/billing-client.ts"],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "setupIntents.create",
    pattern: /setupIntents\.create/g,
    allowlist: [
      "lib/stripe/setup-intent.ts",
    ],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "accounts.create",
    pattern: /(?<!core\.)accounts\.create\b/g,
    allowlist: [
      "lib/stripe/account.ts",
    ],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "v2.core.accounts.create",
    pattern: /core\.accounts\.create\b/g,
    allowlist: ["lib/stripe/account.ts"],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "accountLinks.create",
    pattern: /accountLinks\.create/g,
    allowlist: [
      "lib/stripe/account.ts",
    ],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "accounts.createLoginLink",
    pattern: /accounts\.createLoginLink/g,
    allowlist: [
      "lib/stripe/account.ts",
    ],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "confirmSetup (browser)",
    pattern: /confirmSetup/g,
    allowlist: [
      "app/portal/PortalPaymentMethodForm.tsx",
    ],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "tax.registrations.create",
    pattern: /tax\.registrations\.create\b/g,
    allowlist: ["lib/subscriptions/tax-registrations.ts"],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "tax.registrations.update",
    pattern: /tax\.registrations\.update\b/g,
    allowlist: ["lib/subscriptions/tax-registrations.ts"],
    exactly: 1,
    stripComments: true,
  },
  {
    name: "set_studio_require_card_on_file",
    pattern: /set_studio_require_card_on_file/g,
    allowlist: [],
    exactly: 0,
  },
  {
    name: "STRIPE_ALLOW_LIVE_MODE=true",
    pattern: /STRIPE_ALLOW_LIVE_MODE=true/g,
    allowlist: [
      "lib/stripe/server.ts",
    ],
  },
];

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function isExcludedPath(absPath) {
  if (absPath === SCRIPT_PATH) return true;
  const rel = toPosix(path.relative(REPO_ROOT, absPath));
  if (rel.length === 0 || rel.startsWith("..")) return true;
  const segments = rel.split("/");
  for (const seg of segments) {
    if (ALWAYS_EXCLUDED_DIRECTORIES.has(seg)) return true;
  }
  if (TEST_FILE_PATTERN.test(rel)) return true;
  return false;
}

function walk(absRoot) {
  const out = [];
  const visit = (current) => {
    let stat;
    try {
      stat = statSync(current);
    } catch {
      return;
    }
    if (stat.isFile()) {
      if (isExcludedPath(current)) return;
      const ext = path.extname(current);
      if (!INCLUDE_EXTENSIONS.has(ext)) return;
      out.push(current);
      return;
    }
    if (stat.isDirectory()) {
      const basename = path.basename(current);
      if (ALWAYS_EXCLUDED_DIRECTORIES.has(basename)) return;
      let entries;
      try {
        entries = readdirSync(current);
      } catch {
        return;
      }
      for (const e of entries) {
        visit(path.join(current, e));
      }
    }
  };
  visit(absRoot);
  return out;
}

function collectScanFiles() {
  const files = [];
  for (const root of SCAN_ROOTS) {
    const absRoot = path.join(REPO_ROOT, root);
    let exists = true;
    try {
      statSync(absRoot);
    } catch {
      exists = false;
    }
    if (!exists) continue;
    files.push(...walk(absRoot));
  }
  return Array.from(new Set(files)).sort();
}

function relPosix(abs) {
  return toPosix(path.relative(REPO_ROOT, abs));
}

function countMatches(source, pattern) {
  return Array.from(source.matchAll(pattern)).length;
}

function evaluateRule(rule, files) {
  const occurrences = [];
  for (const abs of files) {
    let content;
    try {
      content = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const scanned = rule.stripComments ? stripComments(content) : content;
    const count = countMatches(scanned, rule.pattern);
    if (count > 0) {
      occurrences.push({ path: relPosix(abs), count });
    }
  }
  const allowlist = new Set(rule.allowlist ?? []);
  const offending = occurrences.filter((o) => !allowlist.has(o.path));
  const totalCount = occurrences.reduce((sum, o) => sum + o.count, 0);

  if (offending.length > 0) {
    return {
      ok: false,
      summary: `found in ${offending
        .map((o) => `${o.path} (${o.count})`)
        .join(", ")}`,
      occurrences,
    };
  }
  if (typeof rule.exactly === "number") {
    if (totalCount !== rule.exactly) {
      return {
        ok: false,
        summary: `expected exactly ${rule.exactly} runtime occurrence(s); found ${totalCount} (${
          occurrences.length === 0
            ? "none"
            : occurrences.map((o) => `${o.path}:${o.count}`).join(", ")
        })`,
        occurrences,
      };
    }
  }
  if (allowlist.size === 0 && occurrences.length === 0) {
    return { ok: true, summary: "zero runtime source occurrences" };
  }
  if (typeof rule.exactly === "number" && rule.exactly === 0 && occurrences.length === 0) {
    return { ok: true, summary: "zero runtime source occurrences" };
  }
  return {
    ok: true,
    summary: `${totalCount} occurrence(s), all in allowlisted file(s): ${occurrences.map((o) => `${o.path}:${o.count}`).join(", ")}`,
  };
}

const STRIPE_SERVER_WRITE_SHAPE =
  /\bstripe\.[a-zA-Z0-9_.]+\.(createLoginLink|createRefund|create|update|delete|del|cancel|confirm|capture|finalize|void|expire|reject|attach|detach|approve|decline|release|increment|decrement|verify)\b/g;
const STRIPE_BROWSER_WRITE_SHAPE = /\b(confirmSetup|confirmPayment|confirmCardPayment)\s*\(/g;

const CLASSIFIED_WRITE_PATTERNS = [
  /^stripe\.subscriptions\.(?:cancel|update)$/,
  /paymentIntents\.create/,
  /paymentIntents\.cancel/,
  /refunds\.create/,
  /^stripe\.applicationFees\.createRefund$/,
  /charges\.create/,
  /checkout\.sessions\.create/,
  /^stripe\.checkout\.sessions\.expire$/,
  /^stripe\.billingPortal\.sessions\.create$/,
  /^stripe\.testHelpers\.testClocks\.create$/,
  /customers\.create/,
  /setupIntents\.create/,
  /accounts\.createLoginLink/,
  /accounts\.create\b/,
  /accountLinks\.create/,
  /^stripe\.tax\.registrations\.(?:create|update)$/,
  /confirmSetup\s*\(/,
];

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

function isClassifiedWrite(snippet) {
  return CLASSIFIED_WRITE_PATTERNS.some((p) => p.test(snippet));
}

function evaluateUnknownStripeWrites(files) {
  const offenders = [];
  for (const abs of files) {
    let content;
    try {
      content = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const code = stripComments(content);
    const matches = [
      ...code.matchAll(STRIPE_SERVER_WRITE_SHAPE),
      ...code.matchAll(STRIPE_BROWSER_WRITE_SHAPE),
    ];
    for (const m of matches) {
      if (!isClassifiedWrite(m[0])) {
        offenders.push({ path: relPosix(abs), snippet: m[0].trim() });
      }
    }
  }
  if (offenders.length > 0) {
    return {
      ok: false,
      summary: `unclassified Stripe write(s): ${offenders
        .map((o) => `${o.path} [${o.snippet}]`)
        .join(", ")}`,
    };
  }
  return {
    ok: true,
    summary: "no unclassified Stripe writes (all mutating calls are inventoried)",
  };
}

const GETSTRIPE_CALL_SHAPE = /(?:getStripe(?:For)?|requireStripeForStudio|webhookStripe)\s*\([^)]*\)/g;
function evaluateGetStripeBinding(files) {
  const offenders = [];
  for (const abs of files) {
    let content;
    try {
      content = readFileSync(abs, "utf8");
    } catch {
      continue;
    }
    const code = stripComments(content);
    const re = new RegExp(GETSTRIPE_CALL_SHAPE.source, "g");
    let m;
    while ((m = re.exec(code)) !== null) {
      const before = code.slice(Math.max(0, m.index - 48), m.index);
      if (/function\s+$/.test(before)) continue;
      if (/\b(?:const|let)\s+stripe\s*=\s*(?:await\s+)?$/.test(before)) continue;
      const snippet = (before.slice(-32) + m[0]).replace(/\s+/g, " ").trim();
      offenders.push({ path: relPosix(abs), snippet });
    }
  }
  if (offenders.length > 0) {
    return {
      ok: false,
      summary:
        "getStripe() must be bound as `const stripe = getStripe()`, a renamed/" +
        "aliased/destructured/inline client evades the write inventory: " +
        offenders.map((o) => `${o.path} [${o.snippet}]`).join(", "),
    };
  }
  return {
    ok: true,
    summary:
      "every getStripe() call binds to `const stripe` (no renamed client can evade the inventory)",
  };
}

function main() {
  const files = collectScanFiles();
  if (files.length === 0) {
    console.error(
      "check-stripe-gates: no runtime source files matched the scan scope. Is the repo intact?",
    );
    process.exit(2);
  }
  let allOk = true;
  for (const rule of RULES) {
    const result = evaluateRule(rule, files);
    const tag = result.ok ? "PASS" : "FAIL";
    process.stdout.write(`${tag} ${rule.name}: ${result.summary}\n`);
    if (!result.ok) allOk = false;
  }
  const unknown = evaluateUnknownStripeWrites(files);
  process.stdout.write(
    `${unknown.ok ? "PASS" : "FAIL"} no-unclassified-stripe-writes: ${unknown.summary}\n`,
  );
  if (!unknown.ok) allOk = false;
  const binding = evaluateGetStripeBinding(files);
  process.stdout.write(
    `${binding.ok ? "PASS" : "FAIL"} getStripe-binding: ${binding.summary}\n`,
  );
  if (!binding.ok) allOk = false;
  process.stdout.write(
    `\nScanned ${files.length} runtime source file(s) under ${SCAN_ROOTS.join(", ")}.\n`,
  );
  process.exit(allOk ? 0 : 1);
}

main();
