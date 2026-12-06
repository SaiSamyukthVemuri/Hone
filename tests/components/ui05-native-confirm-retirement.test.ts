import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { execSync } from "node:child_process";
import { ESLint } from "eslint";

const read = (p: string) => readFileSync(p, "utf8");

const SCHEDULE = read("components/treatment-schedule-editor.tsx");
const PORTAL = read("components/portal-messages-card.tsx");
const TAGS = read("components/client-tags-card.tsx");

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

  it("the receiver ban discriminates scope, not spelling — P2-01", async () => {
    const localReceiver = await lintThroughRealConfig(
      'type D = { confirm: (s: string) => boolean };\nexport function r(self: D){ return self.confirm("x"); }',
    );
    expect(localReceiver.caught, "a local `self` is not the global").toBe(false);

    const realGlobal = await lintThroughRealConfig(
      'export function r(){ return self.confirm("x"); }',
    );
    expect(realGlobal.caught, "the real global `self` is still banned").toBe(true);

    const erased = await lintThroughRealConfig(
      'declare const window: { confirm: (s: string) => boolean };\nexport function r(){ return window.confirm("x"); }',
    );
    expect(erased.caught, "an ambient `declare` shadow must not exempt").toBe(true);
  }, 120_000);

  it("ambient globals from an enclosing `declare global` are classified correctly", async () => {
    const cases: Array<[string, string, boolean]> = [
      [
        "declare global var self -> BANNED",
        'declare global { var self: { confirm: (m: string) => boolean } }\nexport function r(){ return self.confirm("x"); }\nexport {};',
        true,
      ],
      [
        "declare global interface Window -> BANNED",
        'declare global { interface Window { confirm: (m: string) => boolean } }\nexport function r(){ return window.confirm("x"); }\nexport {};',
        true,
      ],
      [
        "module-level declare const self (erased) -> BANNED",
        'declare const self: { confirm: (m: string) => boolean };\nexport function r(){ return self.confirm("x"); }',
        true,
      ],
      [
        "declare global var window: Window & typeof globalThis -> BANNED",
        'declare global { var window: Window & typeof globalThis }\nexport function r(){ return window.confirm("x"); }\nexport {};',
        true,
      ],
      [
        "same shape via self -> BANNED",
        'declare global { var self: Window & typeof globalThis }\nexport function r(){ return self.confirm("x"); }\nexport {};',
        true,
      ],
      [
        "local param self IN A FILE THAT ALSO HAS declare global -> LEGAL",
        'declare global { var self: { confirm: (m: string) => boolean } }\ntype D = { confirm: (m: string) => boolean };\nexport function q(self: D){ return self.confirm("x"); }\nexport {};',
        false,
      ],
      [
        "plain local param self -> LEGAL",
        'type D = { confirm: (m: string) => boolean };\nexport function r(self: D){ return self.confirm("x"); }',
        false,
      ],
    ];

    const wrong: string[] = [];
    for (const [label, source, shouldBan] of cases) {
      const v = await lintThroughRealConfig(source);
      if (v.caught !== shouldBan) wrong.push(`${label} (got caught=${v.caught})`);
    }
    expect(wrong, `misclassified: ${wrong.join(" | ")}`).toEqual([]);
  }, 120_000);

  it("the two OPEN defects of the retired resolver are caught by the replacement", async () => {

    const angle = await lintThroughRealConfig(
      'export function r(){ (<typeof window.confirm>window.confirm)("Remove?"); }',
      "app/__ui05_probe.ts",
    );
    expect(angle.fatal, "the .ts probe must parse as TypeScript, not JSX").toBeNull();
    expect(angle.caught, "angle-bracket assertion form must be rejected").toBe(true);

    const template = await lintThroughRealConfig(
      'export const x = `/* ${window.confirm("Remove?")} */`;',
    );
    expect(template.caught, "a call inside a comment-looking template must be rejected").toBe(true);

    const bareTemplate = await lintThroughRealConfig(
      'export const x = `/* ${confirm("Remove?")} */`;',
    );
    expect(bareTemplate.caught, "…and the bare form of it too").toBe(true);

    const realComment = await lintThroughRealConfig(
      '// window.confirm("Remove?")\nexport const k = 1;',
    );
    expect(realComment.caught, "a real comment is not a call").toBe(false);
    const inString = await lintThroughRealConfig('export const s = "window.confirm(x)";');
    expect(inString.caught, "a string is not a call").toBe(false);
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

  it("the financial subtree actually REJECTS both, not just declares both", async () => {
    const finDialog = await lintThroughRealConfig(
      'export function r(){ window.confirm("Remove?"); }',
      "app/(app)/financials/__ui05_probe.ts",
    );
    expect(finDialog.caught, "financials must reject a native dialog").toBe(true);

    const finEsm = await lintThroughRealConfig(
      'export const a = process.getBuiltinModule("fs");',
      "app/(app)/financials/__ui05_probe.ts",
    );
    expect(finEsm.rules, "financials must still reject the FIN form").toContain("properties");

    const libDialog = await lintThroughRealConfig(
      'export function r(){ window.confirm("Remove?"); }',
      "lib/finance/__ui05_probe.ts",
    );
    expect(
      libDialog.caught,
      "lib/finance gets dialog cover ONLY from the repeated set in the FIN block",
    ).toBe(true);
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
    for (const subject of [
      "components/treatment-schedule-editor.tsx",
      "components/portal-messages-card.tsx",
      "components/client-tags-card.tsx",
    ]) {
      expect(swept, `the sweep must actually read ${subject}`).toContain(subject);
    }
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
      const props = optionsOf(rules, "no-restricted-properties").map(
        (o) => `${o.object}.${o.property}`,
      );
      if (!globals.includes("confirm") || !ruleIsError(rules, RECEIVER_RULE)) ungoverned.push(f);
    }
    expect(
      ungoverned,
      `${ungoverned.length} tracked product file(s) outside the lint target set: ${ungoverned.slice(0, 8).join(", ")}`,
    ).toEqual([]);
    expect(swept.length, "the census must cover a real surface").toBeGreaterThan(280);
  }, 300_000);

  it("the ONE excluded path is excluded on purpose, and is covered elsewhere", async () => {
    const rules = await effectiveRules("app/(app)/financials/page.tsx");
    const globals = optionsOf(rules, "no-restricted-globals").map((o) => o.name);
    expect(globals, "the excluded subtree is still governed").toEqual(
      expect.arrayContaining(["confirm", "require"]),
    );

    const cfg = read("eslint.config.mjs");
    const ignoreLines = cfg.match(/ignores: \[[^\]]*\]/g) ?? [];
    expect(
      ignoreLines,
      "exactly one exclusion, and it is the documented FIN overlap",
    ).toEqual(['ignores: ["app/(app)/financials/**"]']);
  }, 120_000);

  it("THE COVERAGE CHECKER BITES — the original pathspec fails it", () => {
    const broken = execSync("git ls-files 'app/**/*.tsx' 'components/**/*.tsx'", {
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);

    const missed = filesNotCovered(broken, /\.tsx$/);
    expect(missed.length, "the original pathspec must be demonstrably lossy").toBeGreaterThan(0);
    for (const subject of [
      "components/treatment-schedule-editor.tsx",
      "components/portal-messages-card.tsx",
      "components/client-tags-card.tsx",
    ]) {
      expect(missed, `the broken pathspec missed ${subject}`).toContain(subject);
    }
  });
});

describe("UI-05: the destructive-action focus contract", () => {
  const HOOK = read("components/use-return-focus.ts");
  const SURFACES = [
    ["portal-messages-card.tsx", PORTAL],
    ["client-tags-card.tsx", TAGS],
    ["treatment-schedule-editor.tsx", SCHEDULE],
  ] as const;

  it("all three surfaces use ONE shared hook, not three local copies", () => {
    for (const [name, src] of SURFACES) {
      expect(src, `${name}: imports the shared hook`).toContain(
        'from "@/components/use-return-focus"',
      );
      expect(src, `${name}: arms the handoff`).toMatch(/useReturnFocus</);
    }
  });

  it("the handoff is keyed on the DIALOG's open state, not on a list length", () => {
    expect(PORTAL).toMatch(/useReturnFocus<[^>]+>\(archiveTarget\)/);
    expect(TAGS).toMatch(/useReturnFocus<[^>]+>\(removeTarget\)/);
    expect(SCHEDULE).toMatch(/useReturnFocus<[^>]+>\(\s*confirming,/);
    expect(HOOK, "the hook documents why a list length is the wrong key").toContain(
      "does NOT unmount",
    );
  });

  it("only the SUCCESS path arms it — cancel and failure keep the primitive's restoration", () => {
    for (const [name, src] of SURFACES) {
      const armed = [...src.matchAll(/arm[A-Za-z]*Focus\(\)/g)];
      expect(armed.length, `${name}: arms exactly once`).toBe(1);
    }
    expect(PORTAL).toMatch(/if \(r\.ok\) \{\s*armHeadingFocus\(\);/);
    expect(SCHEDULE).toMatch(/if \(r\.ok\) \{[\s\S]{0,200}?armScheduleFocus\(\);/);
  });

  it("every anchor is a programmatic-only target that outlives the action", () => {
    for (const [name, src] of SURFACES) {
      const at = src.indexOf("tabIndex={-1}");
      expect(at, `${name}: anchor is out of the Tab order`).toBeGreaterThan(-1);
      const element = src.slice(at, at + 400);
      expect(element, `${name}: anchor uses outline-hidden`).toContain("outline-hidden");
      expect(
        element.replace(/\/\/[^\n]*/g, ""),
        `${name}: anchor never outline-none`,
      ).not.toContain("outline-none");
    }
  });

  it("P3 evidence: ClientTagsCard is fixed but genuinely unmounted", () => {
    let mounts = "";
    try {
      mounts = execSync("git grep -l -- '<ClientTagsCard' app components", {
        encoding: "utf8",
      }).trim();
    } catch {
      mounts = "";
    }
    expect(mounts, "ClientTagsCard is mounted somewhere — add the browser proof").toBe("");
  });
});

describe("UI-05: both surfaces use the shipped dialog with its real contract", () => {
  it("each mounts ConfirmDialog with danger tone and a busy label", () => {
    for (const [name, src] of [
      ["schedule", SCHEDULE],
      ["portal", PORTAL],
      ["tags", TAGS],
    ] as const) {
      expect(src, `${name} imports the dialog`).toContain(
        'from "@/components/confirm-dialog"',
      );
      expect(src, `${name} mounts it`).toMatch(/<ConfirmDialog/);
      expect(src, `${name} is destructive`).toMatch(/tone="danger"/);
      expect(src, `${name} names the in-flight state`).toMatch(/busyLabel="/);
    }
  });

  it("the caller still owns the mutation — pending is passed, not invented", () => {
    expect(SCHEDULE).toMatch(/pending=\{pending\}/);
    expect(PORTAL).toMatch(/pending=\{archivePending\}/);
  });

  it("failure keeps the dialog OPEN and does not render the error twice", () => {
    expect(SCHEDULE).toMatch(/error=\{confirming \? error : null\}/);
    expect(SCHEDULE).toMatch(/\{error && !confirming && \(/);
    expect(PORTAL).toMatch(/error=\{archiveTarget \? archiveError : null\}/);
    expect(PORTAL).toMatch(/\{archiveError && !archiveTarget && \(/);
  });

  it("success closes the dialog; failure does not", () => {
    expect(SCHEDULE).toMatch(
      /if \(r\.ok\) \{[\s\S]{0,240}?setConfirming\(false\);/,
    );
    expect(SCHEDULE).toMatch(/\} else \{[\s\S]{0,200}?setError\(r\.error\);/);
    expect(PORTAL).toMatch(
      /if \(r\.ok\) \{[\s\S]{0,240}?setArchiveTarget\(null\);/,
    );
    expect(PORTAL).toMatch(/\} else \{\s*setArchiveError\(r\.error\);\s*\}/);
  });

  it("the portal card tracks WHICH message, which confirm() carried implicitly", () => {
    expect(PORTAL).toMatch(/const \[archiveTarget, setArchiveTarget\]/);
    expect(PORTAL).toMatch(/open=\{archiveTarget !== null\}/);
    expect(PORTAL).toMatch(/if \(!archiveTarget\) return;/);
    expect(PORTAL).toMatch(/fd\.set\("message_id", archiveTarget\)/);
  });

  it("the tags card tracks WHICH tag, and refuses to fire without one", () => {
    expect(TAGS).toMatch(/const \[removeTarget, setRemoveTarget\]/);
    expect(TAGS).toMatch(/open=\{removeTarget !== null\}/);
    expect(TAGS).toMatch(/if \(!removeTarget\) return;/);
    expect(TAGS).toMatch(/error=\{removeTarget \? error : null\}/);
    expect(TAGS).toMatch(/\{error && !removeTarget && \(/);
    expect(TAGS).toMatch(/await removeAction\(fd\)/);
    expect(TAGS).toMatch(/fd\.set\("tag_id", tagId\)/);
  });

  it("invents no dialog of its own, and adds no dependency", () => {
    for (const [name, src] of [
      ["schedule", SCHEDULE],
      ["portal", PORTAL],
      ["tags", TAGS],
    ] as const) {
      expect(src, `${name} must not portal its own overlay`).not.toMatch(/createPortal/);
      expect(src, `${name} must not declare a native <dialog>`).not.toMatch(/<dialog[\s/>]/);
      expect(src, `${name} must not set aria-modal itself`).not.toMatch(/aria-modal=/);
    }
    expect(
      read("components/confirm-dialog.tsx"),
      "the shipped dialog is the thing that sets aria-modal",
    ).toMatch(/aria-modal=/);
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
