import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
const REPO_ROOT = path.resolve(__dirname, "../..");
const SCRIPT_PATH = path.resolve(REPO_ROOT, "scripts/check-stripe-gates.mjs");
const SCRIPT_SOURCE = readFileSync(SCRIPT_PATH, "utf8");
describe("check-stripe-gates script (PR #154)", () => {
  it("exits 0 and prints PASS for every rule against the current clean repo", () => {
    const result = spawnSync("node", [SCRIPT_PATH], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(result.status, result.stderr ?? result.stdout).toBe(0);
    const stdout = result.stdout ?? "";
    expect(stdout).toMatch(/^PASS paymentIntents\.create:/m);
    expect(stdout).toMatch(/^PASS paymentIntents\.cancel:/m);
    expect(stdout).toMatch(/^PASS charges\.create:/m);
    expect(stdout).toMatch(/^PASS refunds\.create:/m);
    expect(stdout).toMatch(/^PASS checkout\.sessions:/m);
    expect(stdout).toMatch(/^PASS set_studio_require_card_on_file:/m);
    expect(stdout).toMatch(/^PASS STRIPE_ALLOW_LIVE_MODE=true:/m);
    expect(stdout).toMatch(/^PASS getStripe-binding:/m);
    expect(stdout).toContain("lib/billing/session-payment-charge.ts");
    expect(stdout).toContain("lib/stripe/server.ts");
  });
  it("excludes docs, tests, migrations, scripts, and the script itself from the scan", () => {
    expect(SCRIPT_SOURCE).toMatch(/SCAN_ROOTS\s*=\s*\[[^\]]*"app"[^\]]*"lib"/);
    expect(SCRIPT_SOURCE).toMatch(/"components"/);
    expect(SCRIPT_SOURCE).toMatch(/"middleware\.ts"/);
    expect(SCRIPT_SOURCE).toMatch(/"next\.config\.ts"/);
    for (const dir of [
      "node_modules",
      ".next",
      ".git",
      ".github",
      "coverage",
      "docs",
      "tests",
      "supabase",
      "scripts",
    ]) {
      expect(
        SCRIPT_SOURCE,
        `expected exclusion list to include ${dir}`,
      ).toContain(`"${dir}"`);
    }
    expect(SCRIPT_SOURCE).toMatch(/SCRIPT_PATH\s*=\s*realpathSync/);
    expect(SCRIPT_SOURCE).toMatch(
      /if \(absPath === SCRIPT_PATH\) return true;/,
    );
    expect(SCRIPT_SOURCE).toMatch(
      /TEST_FILE_PATTERN\s*=\s*\/\\\.\(test\|spec\)\\\.\(ts\|tsx\|js\|jsx\)\$\//,
    );
  });
  it("declares the documented allowlists for paymentIntents.create and STRIPE_ALLOW_LIVE_MODE=true", () => {
    expect(SCRIPT_SOURCE).toMatch(
      /name:\s*"paymentIntents\.create"[\s\S]{0,1200}allowlist:\s*\[[\s\S]{0,1200}"lib\/billing\/session-payment-charge\.ts"/,
    );
    expect(SCRIPT_SOURCE).not.toMatch(/manual-fee-charge\.ts"/);
    expect(SCRIPT_SOURCE).toMatch(
      /name:\s*"STRIPE_ALLOW_LIVE_MODE=true"[\s\S]{0,800}allowlist:\s*\[[\s\S]{0,500}"lib\/stripe\/server\.ts"/,
    );
  });
});
describe("check-stripe-gates: money-movement gate stays 1/1/0/0 (PR #309; checkout.sessions is the HON-70 billing adapter only)", () => {
  it("prints the exact money-movement PASS lines verify-production.mjs relies on", () => {
    const result = spawnSync("node", [SCRIPT_PATH], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(result.status, result.stderr ?? result.stdout).toBe(0);
    const stdout = result.stdout ?? "";
    expect(stdout).toMatch(
      /^PASS paymentIntents\.create: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/billing\/session-payment-charge\.ts:1$/m,
    );
    expect(stdout).toMatch(/^PASS charges\.create: zero runtime source occurrences$/m);
    expect(stdout).toMatch(
      /^PASS refunds\.create: 2 occurrence\(s\), all in allowlisted file\(s\): lib\/billing\/payment-partial-refund\.ts:1, lib\/billing\/payment-refund\.ts:1$/m,
    );
    expect(stdout).toMatch(
      /^PASS checkout\.sessions: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/subscriptions\/billing-client\.ts:1$/m,
    );
  });
});
describe("check-stripe-gates: non-money Stripe writes are pinned (PR #309)", () => {
  it("all eight non-money writes PASS with exactly-one, in their allowlisted file", () => {
    const result = spawnSync("node", [SCRIPT_PATH], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });
    expect(result.status, result.stderr ?? result.stdout).toBe(0);
    const stdout = result.stdout ?? "";
    expect(stdout).toMatch(/^PASS customers\.create: 2 occurrence\(s\), all in allowlisted file\(s\): lib\/stripe\/setup-intent\.ts:1, lib\/subscriptions\/billing-client\.ts:1$/m);
    expect(stdout).toMatch(/^PASS testClocks\.create: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/subscriptions\/billing-client\.ts:1$/m);
    expect(stdout).toMatch(/^PASS setupIntents\.create: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/stripe\/setup-intent\.ts:1$/m);
    expect(stdout).toMatch(/^PASS accounts\.create: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/stripe\/account\.ts:1$/m);
    expect(stdout).toMatch(/^PASS accountLinks\.create: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/stripe\/account\.ts:1$/m);
    expect(stdout).toMatch(/^PASS accounts\.createLoginLink: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/stripe\/account\.ts:1$/m);
    expect(stdout).toMatch(/^PASS tax\.registrations\.create: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/subscriptions\/tax-registrations\.ts:1$/m);
    expect(stdout).toMatch(/^PASS tax\.registrations\.update: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/subscriptions\/tax-registrations\.ts:1$/m);
    expect(stdout).toMatch(/^PASS confirmSetup \(browser\): 1 occurrence\(s\), all in allowlisted file\(s\): app\/portal\/PortalPaymentMethodForm\.tsx:1$/m);
  });
  it("customers are made in two places: the card form and the test buyer", () => {
    expect(SCRIPT_SOURCE).toMatch(/name:\s*"customers\.create"[\s\S]{0,300}"lib\/stripe\/setup-intent\.ts",\s*"lib\/subscriptions\/billing-client\.ts",\s*\],\s*exactly:\s*2/);
  });
  it("each non-money rule is exactly-count pinned to exactly one file (source shape)", () => {
    for (const [name, file] of [
      ["testClocks.create", "lib/subscriptions/billing-client.ts"],
      ["setupIntents.create", "lib/stripe/setup-intent.ts"],
      ["accounts.create", "lib/stripe/account.ts"],
      ["accountLinks.create", "lib/stripe/account.ts"],
      ["accounts.createLoginLink", "lib/stripe/account.ts"],
      ["tax.registrations.create", "lib/subscriptions/tax-registrations.ts"],
      ["tax.registrations.update", "lib/subscriptions/tax-registrations.ts"],
      ["confirmSetup (browser)", "app/portal/PortalPaymentMethodForm.tsx"],
    ] as const) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const re = new RegExp(
        `name:\\s*"${esc}"[\\s\\S]{0,600}allowlist:\\s*\\[[\\s\\S]{0,400}"${file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[\\s\\S]{0,200}exactly:\\s*1`,
      );
      expect(SCRIPT_SOURCE, `expected pinned rule for ${name}`).toMatch(re);
    }
  });
  it("prints PASS for the unknown-write catch-all on the clean repo", () => {
    const result = spawnSync("node", [SCRIPT_PATH], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(result.stdout ?? "").toMatch(/^PASS no-unclassified-stripe-writes:/m);
  });
});
describe("check-stripe-gates: unknown Stripe writes hard-fail (PR #309)", () => {
  let dir: string | null = null;
  function runAgainst(relFile: string, contents: string) {
    dir = makeTmpDir("stripe-gate-");
    const abs = path.join(dir, relFile);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, contents, "utf8");
    return spawnSync("node", [SCRIPT_PATH], { cwd: dir, encoding: "utf8" });
  }
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  it("hard-fails on an unclassified server Stripe write (new verb)", () => {
    const r = runAgainst("lib/x.ts", "const stripe = {};\nawait stripe.paymentIntents.capture(id);\n");
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL no-unclassified-stripe-writes:/m);
    expect(r.stdout ?? "").toContain("paymentIntents.capture");
    expect(r.stdout ?? "").toContain("lib/x.ts");
  });
  it("hard-fails on an unclassified server Stripe write (new namespace)", () => {
    const r = runAgainst("app/y.ts", "await stripe.terminal.readers.create({});\n");
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL no-unclassified-stripe-writes:/m);
    expect(r.stdout ?? "").toContain("terminal.readers.create");
  });
  it("a platform fee, or its return, can be sent from one place each; only the test fakes may also answer with one (HON-90)", () => {
    const real = spawnSync("node", [SCRIPT_PATH], { cwd: REPO_ROOT, encoding: "utf8" }).stdout ?? "";
    expect(real).toMatch(/^PASS applicationFees\.createRefund: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/billing\/platform-fee-settlement\.ts:1$/m);
    expect(real).toMatch(/^PASS application fee on a charge: 3 occurrence\(s\), all in allowlisted file\(s\): .*lib\/billing\/session-payment-charge\.ts:1/m);
    for (const [file, code, rule] of [
      ["lib/subscriptions/x.ts", "const p = { application_fee_percent: 1 };\n", "application fee on a charge"],
      ["lib/billing/x.ts", "const p = { application_fee_amount: 50 };\n", "application fee on a charge"],
      ["lib/billing/x.ts", "await stripe.applicationFees.createRefund(id, {});\n", "applicationFees.createRefund"],
    ]) {
      const r = runAgainst(file, code);
      expect(r.status).not.toBe(0);
      expect(r.stdout ?? "").toContain(`FAIL ${rule}: `);
    }
  });
  it("hard-fails on an unclassified browser Stripe write (confirmPayment)", () => {
    const r = runAgainst("app/z.tsx", "const { error } = await stripe.confirmPayment({});\n");
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL no-unclassified-stripe-writes:/m);
    expect(r.stdout ?? "").toContain("confirmPayment");
  });
  it("does NOT fail the catch-all on comment-only Stripe method mentions", () => {
    const r = runAgainst(
      "lib/c.ts",
      "// we intentionally do not call stripe.paymentIntents.capture here\n/* nor stripe.foo.update */\nexport const x = 1;\n",
    );
    expect(r.stdout ?? "").toMatch(/^PASS no-unclassified-stripe-writes:/m);
  });
  it("does NOT fail the catch-all on read-only Stripe calls (retrieve/list)", () => {
    const r = runAgainst(
      "lib/r.ts",
      "await stripe.paymentIntents.retrieve(id);\nawait stripe.accounts.retrieve(a);\nawait stripe.customers.list();\n",
    );
    expect(r.stdout ?? "").toMatch(/^PASS no-unclassified-stripe-writes:/m);
  });
  it("does NOT fail the catch-all when only the classified writes appear", () => {
    const r = runAgainst(
      "lib/ok.ts",
      "await stripe.customers.create({});\nawait stripe.accounts.createLoginLink(a);\nconst e = await stripe.confirmSetup({});\n",
    );
    expect(r.stdout ?? "").toMatch(/^PASS no-unclassified-stripe-writes:/m);
  });
});
describe("check-stripe-gates: getStripe() binding convention (PR #321)", () => {
  let dir: string | null = null;
  function runAgainst(files: Record<string, string>) {
    dir = makeTmpDir("stripe-bind-");
    for (const [rel, contents] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, contents, "utf8");
    }
    return spawnSync("node", [SCRIPT_PATH], { cwd: dir, encoding: "utf8" });
  }
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  it("HARD-FAILS a renamed client (const s = getStripe(); s.transfers.create)", () => {
    const r = runAgainst({
      "lib/evil.ts": "const s = getStripe();\nawait s.transfers.create({});\n",
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL getStripe-binding:/m);
    expect(r.stdout ?? "").toContain("lib/evil.ts");
    expect(r.stdout ?? "").toMatch(/^PASS no-unclassified-stripe-writes:/m);
  });
  it("HARD-FAILS another renamed client (const client = getStripe(); client.refunds.create)", () => {
    const r = runAgainst({
      "lib/e2.ts": "const client = getStripe();\nawait client.refunds.create({});\n",
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL getStripe-binding:/m);
  });
  it("HARD-FAILS a destructured client (const { paymentIntents } = getStripe())", () => {
    const r = runAgainst({
      "lib/e3.ts": "const { paymentIntents } = getStripe();\nawait paymentIntents.create({});\n",
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL getStripe-binding:/m);
  });
  it("HARD-FAILS an inline client chain (getStripe().payouts.create)", () => {
    const r = runAgainst({
      "app/e4.ts": "await getStripe().payouts.create({});\n",
    });
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL getStripe-binding:/m);
  });
  it("PASSES the binding gate for the canonical `const stripe = getStripe()`", () => {
    const r = runAgainst({
      "lib/good.ts": "const stripe = getStripe();\nawait stripe.customers.create({});\n",
    });
    expect(r.stdout ?? "").toMatch(/^PASS getStripe-binding:/m);
    expect(r.stdout ?? "").not.toMatch(/^FAIL getStripe-binding:/m);
  });
  it("does NOT flag the getStripe DEFINITION site (function getStripe())", () => {
    const r = runAgainst({
      "lib/stripe/server.ts": "export function getStripe() {\n  return {};\n}\n",
    });
    expect(r.stdout ?? "").toMatch(/^PASS getStripe-binding:/m);
  });
  it("does NOT flag comment-only or import mentions of getStripe", () => {
    const r = runAgainst({
      "lib/c.ts": "// const s = getStripe(); is forbidden\nimport { getStripe } from '@/lib/stripe/server';\nexport const x = 1;\n",
    });
    expect(r.stdout ?? "").toMatch(/^PASS getStripe-binding:/m);
  });
  it.each([
    "transfers.create",
    "payouts.create",
    "subscriptions.create",
    "invoices.create",
    "applicationFees.create",
    "charges.create",
  ])("HARD-FAILS a direct dangerous write: stripe.%s", (call) => {
    const r = runAgainst({ "lib/d.ts": `const stripe = getStripe();\nawait stripe.${call}({});\n` });
    expect(r.status).not.toBe(0);
    const failed =
      /^FAIL no-unclassified-stripe-writes:/m.test(r.stdout ?? "") ||
      /^FAIL charges\.create:/m.test(r.stdout ?? "");
    expect(failed, r.stdout).toBe(true);
  });
  it("read-only calls on dangerous resources stay allowed (no overbroadening)", () => {
    const r = runAgainst({
      "lib/reads.ts":
        "const stripe = getStripe();\nawait stripe.invoices.retrieve(i);\nawait stripe.subscriptions.list();\nawait stripe.transfers.retrieve(t);\n",
    });
    expect(r.stdout ?? "").toMatch(/^PASS no-unclassified-stripe-writes:/m);
    expect(r.stdout ?? "").toMatch(/^PASS getStripe-binding:/m);
  });
});
describe("check-stripe-gates: Stripe client construction is pinned to two files (Insurance G-2)", () => {
  const FILES = ["lib/stripe/server.ts", "lib/subscriptions/billing-client.ts"];
  const NEW = "const c = new Stripe(secret, {});\n";
  let dir: string | null = null;
  function runAgainst(files: Record<string, string>) {
    dir = makeTmpDir("stripe-ctor-");
    for (const [rel, contents] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, contents, "utf8");
    }
    return spawnSync("node", [SCRIPT_PATH], { cwd: dir, encoding: "utf8" });
  }
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  it("passes with exactly one constructor in each of the two files (anti-vacuity: the detector counts both)", () => {
    const r = runAgainst({ [FILES[0]]: NEW, [FILES[1]]: NEW });
    expect(r.stdout ?? "").toMatch(/^PASS new Stripe\(: 2 occurrence\(s\)/m);
  });
  it("HARD-FAILS a third constructor in any other file", () => {
    const r = runAgainst({ [FILES[0]]: NEW, [FILES[1]]: NEW, "lib/other/billing2.ts": NEW });
    expect(r.status).not.toBe(0);
    expect(r.stdout ?? "").toMatch(/^FAIL new Stripe\(:/m);
    expect(r.stdout ?? "").toContain("lib/other/billing2.ts");
  });
  it("HARD-FAILS a renamed second client inside the billing adapter", () => {
    const r = runAgainst({ [FILES[0]]: NEW, [FILES[1]]: NEW + "const billing = new Stripe(k, {});\n" });
    expect(r.stdout ?? "").toMatch(/^FAIL new Stripe\(:/m);
  });
  it("HARD-FAILS when a constructor disappears (the pin cannot silently shrink)", () => {
    const r = runAgainst({ [FILES[0]]: NEW });
    expect(r.stdout ?? "").toMatch(/^FAIL new Stripe\(:/m);
  });
  it("source shape: exactly 2, two allowlisted files", () => {
    expect(SCRIPT_SOURCE).toMatch(/name: "new Stripe\(",[\s\S]*?allowlist: \["lib\/stripe\/server\.ts", "lib\/subscriptions\/billing-client\.ts"\],\s*exactly: 2,/);
  });
  it("the real repo has exactly those two constructors", () => {
    const r = spawnSync("node", [SCRIPT_PATH], { cwd: REPO_ROOT, encoding: "utf8" });
    expect(r.stdout ?? "").toMatch(/^PASS new Stripe\(: 2 occurrence\(s\)/m);
  });
});
describe("check-stripe-gates: checkout.sessions is the HON-70 billing adapter only", () => {
  const BILLING_CLIENT = "lib/subscriptions/billing-client.ts";
  const CALL = "await stripe.checkout.sessions.create({});\n";
  let dir: string | null = null;
  function runAgainst(files: Record<string, string>) {
    dir = makeTmpDir("stripe-checkout-");
    for (const [rel, contents] of Object.entries(files)) {
      const abs = path.join(dir, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, contents, "utf8");
    }
    return spawnSync("node", [SCRIPT_PATH], { cwd: dir, encoding: "utf8" });
  }
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  it("allowlists exactly one file with exactly one occurrence (source shape)", () => {
    expect(SCRIPT_SOURCE).toMatch(
      /name: "checkout\.sessions",[\s\S]*?allowlist: \[[\s\S]*?"lib\/subscriptions\/billing-client\.ts",\s*\],\s*exactly: 1,/,
    );
  });
  it("passes with the one call in the billing adapter (anti-vacuity: the detector counts it)", () => {
    const r = runAgainst({ [BILLING_CLIENT]: CALL });
    expect(r.stdout ?? "").toMatch(
      /^PASS checkout\.sessions: 1 occurrence\(s\), all in allowlisted file\(s\): lib\/subscriptions\/billing-client\.ts:1$/m,
    );
  });
  it.each(["lib/billing/x.ts", "lib/stripe/x.ts", "lib/subscriptions/other.ts", "app/api/stripe/webhook/x.ts", "app/api/billing/webhook/x.ts"])(
    "HARD-FAILS a Checkout Session created anywhere else (%s)",
    (file) => {
      const r = runAgainst({ [file]: CALL });
      expect(r.status).not.toBe(0);
      expect(r.stdout ?? "").toMatch(/^FAIL checkout\.sessions: found in /m);
      expect(r.stdout ?? "").toContain(file);
    },
  );
  it("HARD-FAILS a second call in the allowlisted file (exactly one)", () => {
    const r = runAgainst({ [BILLING_CLIENT]: CALL + CALL });
    expect(r.stdout ?? "").toMatch(/^FAIL checkout\.sessions:/m);
  });
  it("HARD-FAILS when the adapter is missing (the pin cannot silently go to zero)", () => {
    const r = runAgainst({ "lib/x.ts": "export {};\n" });
    expect(r.stdout ?? "").toMatch(/^FAIL checkout\.sessions:/m);
  });
  it("permits exactly one subscription update in the sandbox billing adapter", () => {
    const call = `await stripe.subscriptions.update(id);\n`;
    expect(runAgainst({ [BILLING_CLIENT]: call }).stdout).toContain("PASS subscriptions.update: 1 occurrence(s)");
    expect(runAgainst({ [BILLING_CLIENT]: call + call }).stdout).toContain("FAIL subscriptions.update");
    expect(runAgainst({ "lib/stripe/x.ts": call }).stdout).toContain("FAIL subscriptions.update");
  });
  it("permits closing an open payment page twice in the billing adapter, and nowhere else", () => {
    const call = "await stripe.checkout.sessions.expire(id);\n";
    expect(runAgainst({ [BILLING_CLIENT]: call + call }).stdout).toContain("PASS checkout.sessions.expire: 2 occurrence(s)");
    expect(runAgainst({ [BILLING_CLIENT]: call + call + call }).stdout).toContain("FAIL checkout.sessions.expire");
    expect(runAgainst({ "lib/stripe/x.ts": call }).stdout).toContain("FAIL checkout.sessions.expire: found in ");
    expect(runAgainst({ [BILLING_CLIENT]: call + call }).stdout).toMatch(/^FAIL checkout\.sessions:/m);
  });
  it("HARD-FAILS an immediate subscription cancel anywhere, including the billing adapter", () => {
    const call = `await stripe.subscriptions.cancel(id);\n`;
    expect(runAgainst({ [BILLING_CLIENT]: "export {};\n" }).stdout).toContain("PASS subscriptions.cancel: zero runtime source occurrences");
    expect(runAgainst({ [BILLING_CLIENT]: call }).stdout).toContain("FAIL subscriptions.cancel");
    expect(runAgainst({ "lib/stripe/x.ts": call }).stdout).toContain("FAIL subscriptions.cancel");
  });
  it("the billing client never uses getStripe() or the Connect key (separate account and client)", () => {
    const src = readFileSync(path.resolve(REPO_ROOT, BILLING_CLIENT), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    expect(src).toContain("stripe.checkout.sessions.create");
    expect(src).not.toMatch(/\bgetStripe\b/);
    expect(src).not.toMatch(/@\/lib\/stripe\//);
    expect(src).not.toMatch(/(?<![A-Z0-9_])STRIPE_SECRET_KEY\b/);
    expect(src).toContain("HONE_BILLING_STRIPE_SECRET_KEY");
  });
});
