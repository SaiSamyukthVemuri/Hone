import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { ESLint } from "eslint";
const read = (p: string) => readFileSync(p, "utf8");
function sweptFiles(): string[] {
  return execSync("git ls-files '*.tsx' '*.ts'", { encoding: "utf8" })
    .split("\n")
    .filter(Boolean)
    .filter((f) => f.startsWith("app/") || f.startsWith("components/"));
}
function walkedFiles(exts = /\.tsx?$/): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(full);
      else if (exts.test(entry.name)) out.push(full);
    }
  };
  walk("app");
  walk("components");
  return out;
}
function filesNotCovered(candidate: string[], exts?: RegExp): string[] {
  const have = new Set(candidate);
  return walkedFiles(exts).filter((f) => !have.has(f));
}
const DIALOG_RULES = new Set([
  "no-restricted-globals",
  "no-restricted-properties",
  "no-restricted-syntax",
  "hone-dialog/no-native-dialog-receiver",
]);
let eslintInstance: ESLint | null = null;
const lintProbe = (): ESLint => (eslintInstance ??= new ESLint({ cwd: process.cwd() }));
type Verdict = { caught: boolean; rules: string[]; fatal: string | null };
async function lintThroughRealConfig(
  source: string,
  filePath = "components/__ui05_probe.tsx",
): Promise<Verdict> {
  const results = await lintProbe().lintText(source, { filePath, warnIgnored: false });
  const msgs = results.flatMap((r) => r.messages);
  const fatal = msgs.find((m) => m.fatal);
  const mine = msgs.filter((m) => m.ruleId && DIALOG_RULES.has(m.ruleId));
  return {
    caught: mine.length > 0,
    rules: [
      ...new Set(
        mine.map((m) =>
          m.ruleId!.replace("hone-dialog/no-native-dialog-receiver", "properties").replace("no-restricted-", ""),
        ),
      ),
    ].sort(),
    fatal: fatal ? fatal.message : null,
  };
}
async function effectiveRules(filePath: string): Promise<Record<string, unknown[]>> {
  const cfg = (await lintProbe().calculateConfigForFile(filePath)) as {
    rules?: Record<string, unknown[]>;
  };
  return cfg.rules ?? {};
}
const ruleIsError = (rules: Record<string, unknown[]>, key: string): boolean => {
  const entry = rules[key] as unknown;
  const severity = Array.isArray(entry) ? entry[0] : entry;
  return severity === 2 || severity === "error";
};
const RECEIVER_RULE = "hone-dialog/no-native-dialog-receiver";
const SUBJECTS = [
  "components/treatment-schedule-editor.tsx",
  "components/portal-messages-card.tsx",
  "components/client-tags-card.tsx",
];
const optionsOf = (rules: Record<string, unknown[]>, key: string): Array<Record<string, unknown>> =>
  ((rules[key] as unknown[] | undefined) ?? []).slice(1) as Array<Record<string, unknown>>;
const NATIVE_FORMS: Array<[string, string, string?]> = [
  ["N1  bare confirm()", 'export function r(){ confirm("Remove?"); }'],
  ["N2  window.confirm", 'export function r(){ window.confirm("Remove?"); }'],
  ["N3  globalThis.confirm", 'export function r(){ globalThis.confirm("Remove?"); }'],
  ["N4  self.confirm", 'export function r(){ self.confirm("Remove?"); }'],
  ["N5  window[\"confirm\"]", 'export function r(){ window["confirm"]("Remove?"); }'],
  ["N6  window[`confirm`]", 'export function r(){ window[`confirm`]("Remove?"); }'],
  ["N7  (window.confirm)()", 'export function r(){ (window.confirm)("Remove?"); }'],
  ["N8  (confirm)()", 'export function r(){ (confirm)("Remove?"); }'],
  ["N9  (window.confirm as any)()", 'export function r(){ (window.confirm as any)("Remove?"); }'],
  ["N10 window.confirm!()", 'export function r(){ window.confirm!("Remove?"); }'],
  ["N11 declare const confirm", 'declare const confirm: (s: string) => boolean;\nexport function r(){ confirm("Remove?"); }'],
  ["N12 static-block var", 'class C { static { var confirm = 1; } }\nexport function r(){ confirm("Remove?"); }'],
  ["N13 import { type confirm }", 'import { type confirm } from "./t";\nexport function r(){ confirm("Remove?"); }'],
  ["N14 ((confirm))()", 'export function r(){ ((confirm))("Remove?"); }'],
  ["N15 declare global { var }", 'declare global { var confirm: (s: string) => boolean; }\nexport function r(){ confirm("Remove?"); }'],
  ["N16 import type confirm from", 'import type confirm from "./t";\nexport function r(){ confirm("Remove?"); }'],
  ["N17 alert / prompt", 'export function r(){ window["alert"]("x"); prompt("y"); }'],
];
const LEGITIMATE_BINDINGS: Array<[string, string, string?]> = [
  ["L1  const local", 'export function r(){ const confirm = (s: string) => true; return confirm("x"); }'],
  ["L2  function declaration", 'function confirm(s: string){ return true; }\nexport function r(){ return confirm("x"); }'],
  ["L3  parameter", 'export function r(confirm: (s: string) => boolean){ return confirm("x"); }'],
  ["L4  value import", 'import { confirm } from "./ui";\nexport function r(){ return confirm("x"); }'],
  ["L5  value default import", 'import confirm from "./ui";\nexport function r(){ return confirm("x"); }'],
  ["L6  non-global receiver", 'const dialog = { confirm(s: string){ return true; } };\nexport function r(){ return dialog.confirm("x"); }'],
  ["L7  similar names", 'export function r(onConfirm: () => void, handleConfirm: () => void){ onConfirm(); handleConfirm(); }'],
  ["L8  ConfirmDialog usage", 'import { ConfirmDialog } from "@/components/confirm-dialog";\nexport const C = ConfirmDialog;'],
  ["L9  renamed local", 'import { confirm as ask } from "./ui";\nexport function r(){ return ask("x"); }'],
  ["L10 local receiver named self", 'type D = { confirm: (s: string) => boolean };\nexport function r(self: D){ return self.confirm("x"); }'],
  ["L11 local receiver named window", 'type D = { confirm: (s: string) => boolean };\nexport function r(window: D){ return window.confirm("x"); }'],
  ["L12 local receiver named globalThis", 'type D = { confirm: (s: string) => boolean };\nexport function r(globalThis: D){ return globalThis.confirm("x"); }'],
];
describe("UI-05: ESLint is the enforcement authority for native dialogs", () => {
  it("every native form in the architecture matrix is rejected — 17/17", async () => {
    const missed: string[] = [];
    const parseErrors: string[] = [];
    for (const [label, source, filePath] of NATIVE_FORMS) {
      const v = await lintThroughRealConfig(source, filePath);
      if (v.fatal) parseErrors.push(`${label}: ${v.fatal}`);
      else if (!v.caught) missed.push(label);
    }
    expect(parseErrors, `probe sources must parse: ${parseErrors.join(" | ")}`).toEqual([]);
    expect(missed, `native forms NOT rejected: ${missed.join(" | ")}`).toEqual([]);
    expect(NATIVE_FORMS.length, "the ruling measured 17 native forms").toBe(17);
  }, 120_000);
  it("every legitimate binding stays legal — 0/12 flagged", async () => {
    const flagged: string[] = [];
    for (const [label, source, filePath] of LEGITIMATE_BINDINGS) {
      const v = await lintThroughRealConfig(source, filePath);
      if (v.caught) flagged.push(`${label} -> ${v.rules.join(",")}`);
    }
    expect(flagged, `legitimate bindings wrongly rejected: ${flagged.join(" | ")}`).toEqual([]);
    expect(LEGITIMATE_BINDINGS.length, "9 from the ruling + 3 P2-01 receivers").toBe(12);
  }, 120_000);
  it.each([
    ["P2-01: an ambient `declare` shadow must not exempt", 'declare const window: { confirm: (s: string) => boolean };\nexport function r(){ return window.confirm("x"); }', undefined, true],
    ["declare global var self", 'declare global { var self: { confirm: (m: string) => boolean } }\nexport function r(){ return self.confirm("x"); }\nexport {};', undefined, true],
    [
      "declare global interface Window",
      'declare global { interface Window { confirm: (m: string) => boolean } }\nexport function r(){ return window.confirm("x"); }\nexport {};',
      undefined,
      true,
    ],
    ["module-level declare const self (erased)", 'declare const self: { confirm: (m: string) => boolean };\nexport function r(){ return self.confirm("x"); }', undefined, true],
    [
      "declare global var window: Window & typeof globalThis",
      'declare global { var window: Window & typeof globalThis }\nexport function r(){ return window.confirm("x"); }\nexport {};',
      undefined,
      true,
    ],
    ["the same shape via self", 'declare global { var self: Window & typeof globalThis }\nexport function r(){ return self.confirm("x"); }\nexport {};', undefined, true],
    [
      "a local param self IN A FILE THAT ALSO HAS declare global",
      'declare global { var self: { confirm: (m: string) => boolean } }\ntype D = { confirm: (m: string) => boolean };\nexport function q(self: D){ return self.confirm("x"); }\nexport {};',
      undefined,
      false,
    ],
    ["the angle-bracket assertion form, parsed as TypeScript", 'export function r(){ (<typeof window.confirm>window.confirm)("Remove?"); }', "app/__ui05_probe.ts", true],
    ["a call inside a comment-looking template", 'export const x = `/* ${window.confirm("Remove?")} */`;', undefined, true],
    ["the bare form inside a comment-looking template", 'export const x = `/* ${confirm("Remove?")} */`;', undefined, true],
    ["a real comment, which is not a call", '// window.confirm("Remove?")\nexport const k = 1;', undefined, false],
    ["a string, which is not a call", 'export const s = "window.confirm(x)";', undefined, false],
    ["a native dialog in the financial subtree", 'export function r(){ window.confirm("Remove?"); }', "app/(app)/financials/__ui05_probe.ts", true],
    ["a native dialog in lib/finance (cover ONLY from the repeated FIN set)", 'export function r(){ window.confirm("Remove?"); }', "lib/finance/__ui05_probe.ts", true],
  ] as Array<[string, string, string | undefined, boolean]>)("classifies %s (banned: %s)", async (_label, source, filePath, banned) => {
    const v = await lintThroughRealConfig(source, filePath);
    expect(v.fatal, "the probe must parse").toBeNull();
    expect(v.caught).toBe(banned);
  }, 120_000);
  it("an ordinary product file carries all three enforcement keys", async () => {
    const rules = await effectiveRules("components/client-tags-card.tsx");
    const globals = optionsOf(rules, "no-restricted-globals").map((o) => o.name);
    const props = optionsOf(rules, "no-restricted-properties").map((o) => `${o.object}.${o.property}`);
    const syntax = optionsOf(rules, "no-restricted-syntax");
    expect(globals, "bare dialog globals").toEqual(expect.arrayContaining(["confirm", "alert", "prompt"]));
    expect(ruleIsError(rules, RECEIVER_RULE), "receiver rule armed").toBe(true);
    expect(props, "the receiver ban no longer rides on core").not.toContain("window.confirm");
    expect(syntax.length, "erased-shadow selectors").toBeGreaterThan(0);
  }, 120_000);
  it("FIN keeps EVERY existing restriction and gains the dialog set — proved on the effective config", async () => {
    for (const finPath of ["app/(app)/financials/page.tsx", "lib/finance/money.ts"]) {
      const rules = await effectiveRules(finPath);
      const globals = optionsOf(rules, "no-restricted-globals").map((o) => o.name);
      const props = optionsOf(rules, "no-restricted-properties").map(
        (o) => `${o.object}.${o.property}`,
      );
      const imports = optionsOf(rules, "no-restricted-imports").flatMap(
        (o) => ((o.paths as Array<{ name: string }> | undefined) ?? []).map((x) => x.name),
      );
      const syntax = optionsOf(rules, "no-restricted-syntax");
      for (const esm of ["require", "module", "exports"])
        expect(globals, `${finPath}: FIN keeps \`${esm}\``).toContain(esm);
      expect(props, `${finPath}: FIN keeps process.getBuiltinModule`).toContain(
        "process.getBuiltinModule",
      );
      expect(imports, `${finPath}: FIN keeps node:module`).toContain("node:module");
      expect(globals, `${finPath}: bare confirm forbidden`).toContain("confirm");
      expect(
        ruleIsError(rules, RECEIVER_RULE),
        `${finPath}: receiver rule armed`,
      ).toBe(true);
      expect(syntax.length, `${finPath}: erased-shadow selectors present`).toBeGreaterThan(0);
    }
  }, 120_000);
  it("the financial subtree actually REJECTS the FIN form too, not just declares it", async () => {
    const finEsm = await lintThroughRealConfig(
      'export const a = process.getBuiltinModule("fs");',
      "app/(app)/financials/__ui05_probe.ts",
    );
    expect(finEsm.rules, "financials must still reject the FIN form").toContain("properties");
  }, 120_000);
  it("the repetition is deliberate — neither block relies on option merging", async () => {
    const cfg = read("eslint.config.mjs");
    for (const [name, expected] of [
      ["NATIVE_DIALOG_GLOBALS", 2],
      ["NATIVE_DIALOG_ERASED_SHADOWS", 2],
    ] as const) {
      const spreads = (cfg.match(new RegExp(`\\.\\.\\.${name}`, "g")) ?? []).length;
      expect(spreads, `${name} must be spread into both blocks, found ${spreads}`).toBe(expected);
    }
    for (const [needle, expected] of [
      ['"hone-dialog": nativeDialogPlugin', 2],
      [`"${RECEIVER_RULE}": "error"`, 2],
    ] as const) {
      const hits = cfg.split(needle).length - 1;
      expect(hits, `${needle} must appear in both blocks, found ${hits}`).toBe(expected);
    }
    for (const name of [
      "NATIVE_DIALOG_GLOBALS",
      "NATIVE_DIALOG_ERASED_SHADOWS",
      "nativeDialogPlugin",
    ]) {
      expect((cfg.match(new RegExp(`const ${name} =`, "g")) ?? []).length, `${name} declared once`).toBe(1);
    }
  });
});
describe("UI-05: the sweep is a CENSUS/BACKSTOP, not a semantic authority", () => {
  it("the sweep COVERS its own subjects and the whole surface on disk", () => {
    const swept = sweptFiles();
    for (const subject of SUBJECTS) expect(swept, `the sweep must actually read ${subject}`).toContain(subject);
    expect(swept).toContain("app/layout.tsx");
    expect(swept).toContain("app/page.tsx");
    const unseen = filesNotCovered(swept);
    expect(
      unseen,
      `the sweep does not read ${unseen.length} file(s) on disk: ${unseen.slice(0, 8).join(", ")}`,
    ).toEqual([]);
    expect(swept.length).toBeGreaterThan(280);
  });
  it("EVERY tracked product file is inside the lint target set", async () => {
    const swept = sweptFiles();
    const ungoverned: string[] = [];
    for (const f of swept) {
      const rules = await effectiveRules(f);
      const globals = optionsOf(rules, "no-restricted-globals").map((o) => o.name);
      if (!globals.includes("confirm") || !ruleIsError(rules, RECEIVER_RULE)) ungoverned.push(f);
    }
    expect(
      ungoverned,
      `${ungoverned.length} tracked product file(s) outside the lint target set: ${ungoverned.slice(0, 8).join(", ")}`,
    ).toEqual([]);
    expect(swept.length, "the census must cover a real surface").toBeGreaterThan(280);
  }, 300_000);
  it("the ONE excluded path is the documented FIN overlap, governed by the FIN block", () => {
    const cfg = read("eslint.config.mjs");
    const ignoreLines = cfg.match(/ignores: \[[^\]]*\]/g) ?? [];
    expect(
      ignoreLines,
      "exactly one exclusion, and it is the documented FIN overlap",
    ).toEqual(['ignores: ["app/(app)/financials/**"]']);
  });
  it("THE COVERAGE CHECKER BITES — the original pathspec fails it", () => {
    const broken = execSync("git ls-files 'app/**/*.tsx' 'components/**/*.tsx'", {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    const missed = filesNotCovered(broken, /\.tsx$/);
    expect(missed.length, "the original pathspec must be demonstrably lossy").toBeGreaterThan(0);
    for (const subject of SUBJECTS) expect(missed, `the broken pathspec missed ${subject}`).toContain(subject);
  });
});
describe("UI-05: no dialog dependency was added", () => {
  it("package.json carries no dialog or motion library", () => {
    const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
    const deps = Object.keys(pkg.dependencies);
    for (const banned of [
      "framer-motion",
      "motion",
      "lucide-react",
      "clsx",
      "tailwind-merge",
      "@astryxdesign/core",
      "@radix-ui/react-dialog",
      "@headlessui/react",
      "sweetalert2",
    ]) {
      expect(deps, `${banned} must not be a dependency`).not.toContain(banned);
    }
  });
});
