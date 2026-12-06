import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import ts from "typescript";
import { NAME_ID, readWoff2NameTable } from "./woff2-name-table";

const ROOT = path.resolve(__dirname, "../..");

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);
const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  ".next",
  ".git",
  "playwright-report",
  "test-results",
  "coverage",
]);

function sourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (IGNORED_DIRECTORIES.has(entry)) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      sourceFiles(full, acc);
    } else if (SOURCE_EXTENSIONS.has(path.extname(entry))) {
      acc.push(full);
    }
  }
  return acc;
}

function moduleSpecifiers(src: string): string[] {
  return ts.preProcessFile(src, true, true).importedFiles.map((f) => f.fileName);
}

function codeOnly(src: string): string {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
     true,
    ts.LanguageVariant.JSX,
    src,
  );
  let out = "";
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    const isStringish =
      token === ts.SyntaxKind.StringLiteral ||
      token === ts.SyntaxKind.NoSubstitutionTemplateLiteral ||
      token === ts.SyntaxKind.TemplateHead ||
      token === ts.SyntaxKind.TemplateMiddle ||
      token === ts.SyntaxKind.TemplateTail;
    out += (isStringish ? scanner.getTokenValue() : scanner.getTokenText()) + " ";
    token = scanner.scan();
  }
  return out;
}

function percentDecoded(text: string): string {
  return text.replace(/%[0-9A-Fa-f]{2}/g, (escape) => {
    try {
      return decodeURIComponent(escape);
    } catch {
      return escape;
    }
  });
}

function concatenationCollapsed(text: string): string {
  return text.replace(/\s*\+\s*/g, "");
}

function middlewareMatchers(): string[] {
  const source = ts.createSourceFile(
    "middleware.ts",
    read("middleware.ts"),
    ts.ScriptTarget.Latest,
     true,
  );
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertyAssignment(node) &&
      ((ts.isIdentifier(node.name) && node.name.text === "matcher") ||
        (ts.isStringLiteral(node.name) && node.name.text === "matcher")) &&
      ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const element of node.initializer.elements) {
        if (ts.isStringLiteral(element) || ts.isNoSubstitutionTemplateLiteral(element)) {
          found.push(element.text);
        } else {
          found.push(`<non-literal:${ts.SyntaxKind[element.kind]}>`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const GOOGLE_FONT_HOST = /fonts\.(googleapis|gstatic)\.com/i;

const NEXT_FONT_GOOGLE = /^next\/font\/google$/i;

const LICENSE_DIR = path.join("public", "fonts");

export function oflShortfalls(text: string, holder: string): string[] {
  const missing: string[] = [];
  if (!text.includes(holder)) missing.push(`copyright holder "${holder}"`);
  if (!text.includes("SIL OPEN FONT LICENSE Version 1.1")) missing.push("OFL 1.1 header");
  if (!text.includes("contains the above copyright notice and this license")) {
    missing.push("clause 2 redistribution condition");
  }
  for (const clause of ["PERMISSION", "TERMINATION", "DISCLAIMER"]) {
    if (!text.includes(clause)) missing.push(`${clause} clause`);
  }
  if (text.length <= 3500) missing.push(`body length ${text.length} <= 3500`);
  return missing;
}

export function fontsAlternativesIn(entries: readonly string[]): string[] {
  return entries.flatMap((e) => [...e.matchAll(/fonts\/[^|)]*/g)].map((m) => m[0]));
}

const NOTICES: ReadonlyArray<readonly [string, string]> = [
  ["LICENSE-Inter.txt", "The Inter Project Authors"],
  ["LICENSE-Fraunces.txt", "The Fraunces Project Authors"],
  ["LICENSE-InstrumentSans.txt", "The Instrument Sans Project Authors"],
] as const;

const MAY_NAME_GOOGLE_FONT_HOSTS = new Set([
  path.join("tests", "lib", "security", "headers.test.ts"),
  path.join("tests", "source-guards", "self-hosted-fonts-guards.test.ts"),
]);

const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const APP_FONTS_PATH = "app/_fonts/app-fonts.ts";
const MARKETING_FONTS_PATH = "app/_fonts/marketing-fonts.ts";
const APP_FONTS = read(APP_FONTS_PATH);
const MARKETING_FONTS = read(MARKETING_FONTS_PATH);
const LAYOUT = read("app/layout.tsx");
const MARKETING_ENTRY = read("app/_components/marketing/fonts.ts");

const ALL_SOURCE = sourceFiles(ROOT).map((file) => {
  const text = readFileSync(file, "utf8");
  const code = codeOnly(text);
  return {
    rel: path.relative(ROOT, file),
    specifiers: moduleSpecifiers(text),
    code,
    scanned:
      percentDecoded(code) + "\n" + concatenationCollapsed(percentDecoded(code)),
  };
});

const BUILD_MANIFESTS = ["package.json", "vercel.json"]
  .filter((rel) => existsSync(path.join(ROOT, rel)))
  .map((rel) => ({
    rel,
    scanned: percentDecoded(readFileSync(path.join(ROOT, rel), "utf8")),
  }));

const HOST_SCAN_TARGETS = [
  ...ALL_SOURCE.map(({ rel, scanned }) => ({ rel, scanned })),
  ...BUILD_MANIFESTS,
];

describe("the comment handling this guard depends on", () => {
  it("sees an import hidden behind an inline block comment", () => {
    expect(
      moduleSpecifiers('import { Inter } from /* why */ "next/font/google";'),
    ).toContain("next/font/google");
  });

  it("sees an import on a line that STARTS with a block comment", () => {
    expect(
      moduleSpecifiers('/* lead */ import { Inter } from "next/font/google";'),
    ).toContain("next/font/google");
  });

  it("sees a require() and a re-export, not just a bare import", () => {
    expect(moduleSpecifiers('require("next/font/google");')).toContain(
      "next/font/google",
    );
    expect(
      moduleSpecifiers('export { Inter } from "next/font/google";'),
    ).toContain("next/font/google");
  });

  it("does NOT count a genuinely commented-out import", () => {
    expect(
      moduleSpecifiers('// import { Inter } from "next/font/google";'),
    ).toEqual([]);
    expect(
      moduleSpecifiers('/* import { Inter } from "next/font/google"; */'),
    ).toEqual([]);
  });

  it("detects the Google hosts in ANY casing", () => {
    for (const host of [
      "https://fonts.googleapis.com/css2",
      "https://FONTS.GOOGLEAPIS.COM/css2",
      "https://Fonts.GoogleApis.Com/css2",
      "https://fonts.GSTATIC.com/s/inter.woff2",
    ]) {
      expect(
        GOOGLE_FONT_HOST.test(codeOnly(`const u = "${host}";`)),
        `${host} must be detected`,
      ).toBe(true);
    }
  });

  it("detects a next/font/google import in ANY casing", () => {
    for (const spec of [
      "next/font/google",
      "NEXT/FONT/GOOGLE",
      "Next/Font/Google",
    ]) {
      expect(
        moduleSpecifiers(`import { Inter } from "${spec}";`).some((s) =>
          NEXT_FONT_GOOGLE.test(s),
        ),
        `${spec} must be detected`,
      ).toBe(true);
    }
    expect(
      moduleSpecifiers('import x from "next/font/local";').some((s) =>
        NEXT_FONT_GOOGLE.test(s),
      ),
    ).toBe(false);
  });

  it("keeps a host inside a string but drops one inside a comment", () => {
    expect(codeOnly('const u = "https://fonts.gstatic.com/x";')).toMatch(
      GOOGLE_FONT_HOST,
    );
    expect(codeOnly("// we never call https://fonts.gstatic.com now")).not.toMatch(
      GOOGLE_FONT_HOST,
    );
  });
});

describe("the build never depends on Google Fonts", () => {
  it("no source file imports next/font/google", () => {
    const offenders = ALL_SOURCE.filter(({ specifiers }) =>
      specifiers.some((s) => NEXT_FONT_GOOGLE.test(s)),
    ).map(({ rel }) => rel);

    expect(offenders).toEqual([]);
  });

  it("no build-time input references the Google Fonts hosts", () => {
    const offenders = HOST_SCAN_TARGETS.filter(
      ({ rel, scanned }) =>
        !MAY_NAME_GOOGLE_FONT_HOSTS.has(rel) && GOOGLE_FONT_HOST.test(scanned),
    ).map(({ rel }) => rel);

    expect(offenders).toEqual([]);
  });

  it("CI runs the execution-level host denial on the build", () => {
    const blocker = path.join(ROOT, "scripts", "block-google-fonts.cjs");
    expect(existsSync(blocker), "the block preload must exist").toBe(true);

    const ci = read(".github/workflows/ci.yml");
    const buildStep = ci.match(/- name: Build\n[\s\S]*?\n\n/)?.[0] ?? "";
    expect(buildStep, "CI has no Build step").toContain("npm run build");
    expect(
      buildStep,
      "the CI Build step must load scripts/block-google-fonts.cjs via NODE_OPTIONS",
    ).toMatch(/NODE_OPTIONS:\s*--require \.\/scripts\/block-google-fonts\.cjs/);
  });

  it("the preload actually BLOCKS, on both request stacks", () => {
    const preload = path.join(ROOT, "scripts", "block-google-fonts.cjs");
    const probe = [
      "const host = Buffer.from('Zm9udHMuZ29vZ2xlYXBpcy5jb20=','base64').toString();",
      "let viaHttps = 'NOT_BLOCKED';",
      "try { require('node:https').request('https://' + host + '/css2'); }",
      "catch (e) { if (/BLOCKED_GOOGLE_FONTS/.test(e.message)) viaHttps = 'BLOCKED'; }",
      "fetch('https://' + host + '/css2').then(",
      "  () => console.log(viaHttps + ' FETCH_NOT_BLOCKED'),",
      "  (e) => console.log(viaHttps + (/BLOCKED_GOOGLE_FONTS/.test(String(e)) ? ' FETCH_BLOCKED' : ' FETCH_OTHER'))",
      ");",
    ].join("\n");

    const result = spawnSync(process.execPath, ["--require", preload, "-e", probe], {
      encoding: "utf8",
      timeout: 30_000,
    });
    const out = `${result.stdout ?? ""}`;

    expect(out, "node:https path was not blocked").toContain("BLOCKED");
    expect(out, "global fetch path was not blocked").toContain("FETCH_BLOCKED");
    expect(out).not.toContain("NOT_BLOCKED");
  });

  it("the host scan reaches package.json, not just code files", () => {
    expect(HOST_SCAN_TARGETS.map(({ rel }) => rel)).toContain("package.json");
    const manifest = HOST_SCAN_TARGETS.find(({ rel }) => rel === "package.json");
    expect(manifest!.scanned).toContain('"build"');
  });

  it("guards against a scan that silently walks nothing", () => {
    const paths = ALL_SOURCE.map(({ rel }) => rel);
    expect(ALL_SOURCE.length).toBeGreaterThan(500);
    expect(paths).toContain("app/layout.tsx");
    expect(paths).toContain(APP_FONTS_PATH);
    expect(paths).toContain("next.config.ts");
    expect(paths).toContain(path.join("scripts", "check-production-env-gates.mjs"));
  });
});

describe("the faces are loaded from local files", () => {
  it("both font modules use next/font/local", () => {
    expect(moduleSpecifiers(APP_FONTS)).toContain("next/font/local");
    expect(moduleSpecifiers(MARKETING_FONTS)).toContain("next/font/local");
  });

  it("every referenced .woff2 exists in the repository", () => {
    const referenced = new Set<string>();
    for (const src of [APP_FONTS, MARKETING_FONTS]) {
      for (const m of src.matchAll(/path:\s*"\.\/([^"]+\.woff2)"/g)) {
        referenced.add(m[1]);
      }
    }
    expect(referenced.size).toBeGreaterThan(0);
    const missing = [...referenced].filter(
      (file) => !existsSync(path.join(ROOT, "app/_fonts", file)),
    );
    expect(missing).toEqual([]);
  });

  it("serves the full OFL notice from the DEPLOYED artifact", () => {
    for (const [file, holder] of NOTICES) {
      const full = path.join(ROOT, LICENSE_DIR, file);
      expect(existsSync(full), `${file} must be under ${LICENSE_DIR}`).toBe(true);
      const text = readFileSync(full, "utf8");
      expect(
        oflShortfalls(text, holder),
        `${file} is not a complete OFL notice`,
      ).toEqual([]);
    }
    expect(NOTICES.map(([f]) => f)).toEqual([
      "LICENSE-Inter.txt",
      "LICENSE-Fraunces.txt",
      "LICENSE-InstrumentSans.txt",
    ]);
  });

  it("ONLY the two exact licence URLs bypass the auth middleware", () => {
    const entries = middlewareMatchers();
    expect(entries.length, "no middleware matcher entries found").toBeGreaterThan(0);
    const runsMiddleware = (p: string) =>
      entries.some((e) => new RegExp(`^${e}$`).test(p));

    for (const exempt of [
      ...NOTICES.map(([file]) => `/fonts/${file}`),
    ]) {
      expect(
        runsMiddleware(exempt),
        `${exempt} must NOT be matched by ANY middleware matcher entry`,
      ).toBe(false);
    }

    for (const guarded of [
      "/fonts/private",
      "/fonts/anything",
      ...NOTICES.map(([file]) => `/fonts/${file}/extra`),
      "/fonts",
      "/fontsx/dashboard",
      "/xfonts/dashboard",
      "/FONTS/LICENSE-Inter.txt",
      "/dashboard",
      "/calendar",
      "/settings/data",
    ]) {
      expect(
        runsMiddleware(guarded),
        `${guarded} MUST still run through the auth middleware`,
      ).toBe(true);
    }
  });

  it("the exemption is exact-path, not a prefix", () => {
    const entries = middlewareMatchers();
    expect(
      entries.length,
      "middleware must declare exactly one matcher entry; a second entry in " +
        "path-to-regexp syntax cannot be graded correctly by this guard",
    ).toBe(1);
    const normalised = entries;

    const fontsAlternatives = fontsAlternativesIn(normalised);
    expect(fontsAlternatives.sort()).toEqual(
      [
        "fonts/LICENSE-Fraunces\\.txt$",
        "fonts/LICENSE-Inter\\.txt$",
        "fonts/LICENSE-InstrumentSans\\.txt$",
      ].sort(),
    );
  });

  it("keeps app/fonts/ free as namespace hygiene (NOT the security boundary)", () => {
    expect(
      existsSync(path.join(ROOT, "app", "fonts")),
      "app/fonts/ must not exist: serve static font assets from public/fonts/. " +
        "Note this is hygiene, not protection - the auth boundary is the " +
        "exact-path matcher in middleware.ts.",
    ).toBe(false);
  });

  it("keeps exactly ONE copy of each notice, so they cannot drift", () => {
    const strays = readdirSync(path.join(ROOT, "app/_fonts")).filter((f) =>
      /LICENSE|OFL/i.test(f),
    );
    expect(strays).toEqual([]);
  });

  it("every SERVED binary carries its own copyright and OFL pointer", () => {
    const fonts = readdirSync(path.join(ROOT, "app/_fonts")).filter((f) =>
      f.endsWith(".woff2"),
    );
    expect(fonts.length).toBeGreaterThan(0);
    for (const file of fonts) {
      const names = readWoff2NameTable(path.join(ROOT, "app/_fonts", file));
      const family = file.startsWith("inter")
        ? "Inter"
        : file.startsWith("instrument-sans")
          ? "Instrument Sans"
          : "Fraunces";
      const holder = `The ${family} Project Authors`;
      expect(names[NAME_ID.copyright], `${file} name ID 0`).toContain(holder);
      expect(names[NAME_ID.licenseInfoUrl], `${file} name ID 14`).toMatch(
        /openfontlicense\.org|scripts\.sil\.org\/OFL/,
      );
      expect(names[NAME_ID.family], `${file} name ID 1`).toMatch(
        new RegExp(`^${family}\\b`),
      );
    }
  });

  it("the vendored files are real WOFF2 binaries, not placeholders", () => {
    const fonts = readdirSync(path.join(ROOT, "app/_fonts")).filter((f) =>
      f.endsWith(".woff2"),
    );
    expect(fonts.length).toBeGreaterThan(0);
    for (const file of fonts) {
      const buf = readFileSync(path.join(ROOT, "app/_fonts", file));
      expect(buf.subarray(0, 4).toString("ascii")).toBe("wOF2");
    }
  });
});

describe("CONTROLS — the licence contract can actually fail", () => {

  const noticeText = (file: string): string => {
    try {
      return readFileSync(path.join(ROOT, LICENSE_DIR, file), "utf8");
    } catch {
      return "";
    }
  };
  const REAL = noticeText("LICENSE-InstrumentSans.txt");

  it("the real Instrument Sans notice passes the contract", () => {
    expect(oflShortfalls(REAL, "The Instrument Sans Project Authors")).toEqual([]);
  });

  it("REJECTS a deleted notice", () => {
    const missing = oflShortfalls("", "The Instrument Sans Project Authors");
    expect(missing.length).toBeGreaterThan(0);
    expect(missing).toContain("OFL 1.1 header");
    expect(
      existsSync(path.join(ROOT, LICENSE_DIR, "LICENSE-InstrumentSans.txt")),
    ).toBe(true);
  });

  it("REJECTS a stub that merely names the licence", () => {
    const stub = "Instrument Sans is licensed under the SIL Open Font License (OFL).\n";
    const missing = oflShortfalls(stub, "The Instrument Sans Project Authors");
    expect(missing).toContain("OFL 1.1 header");
    expect(missing).toContain("clause 2 redistribution condition");
    expect(missing).toContain("TERMINATION clause");
  });

  it("REJECTS a TRUNCATED notice that keeps the header", () => {
    const truncated = REAL.slice(0, 1200);
    expect(truncated).toContain("SIL OPEN FONT LICENSE Version 1.1");
    const missing = oflShortfalls(truncated, "The Instrument Sans Project Authors");
    expect(missing.length).toBeGreaterThan(0);
    expect(missing.some((m) => m.startsWith("body length"))).toBe(true);
  });

  it("REJECTS the wrong family's notice under the right filename", () => {
    const inter = noticeText("LICENSE-Inter.txt");
    expect(oflShortfalls(inter, "The Instrument Sans Project Authors")).toContain(
      'copyright holder "The Instrument Sans Project Authors"',
    );
  });

  it("REJECTS a matcher that DROPS the Instrument Sans exact path", () => {
    const dropped = middlewareMatchers().map((e) =>
      e.replace("fonts/LICENSE-InstrumentSans\\.txt$|", ""),
    );
    const alts = fontsAlternativesIn(dropped);
    expect(alts).not.toContain("fonts/LICENSE-InstrumentSans\\.txt$");
    expect(alts.length).toBe(2);
  });

  it("REJECTS a matcher WIDENED to a /fonts/ prefix", () => {
    const widened = middlewareMatchers().map((e) =>
      e.replace(
        "fonts/LICENSE-Inter\\.txt$|fonts/LICENSE-Fraunces\\.txt$|fonts/LICENSE-InstrumentSans\\.txt$|",
        "fonts/|",
      ),
    );
    const alts = fontsAlternativesIn(widened);
    expect(alts, "a widened matcher must not look like the exact allowlist").not.toEqual([
      "fonts/LICENSE-Fraunces\\.txt$",
      "fonts/LICENSE-Inter\\.txt$",
      "fonts/LICENSE-InstrumentSans\\.txt$",
    ]);
    expect(alts).toContain("fonts/");
    const runsMiddleware = (pth: string, entries: readonly string[]): boolean =>
      entries.some((e) => new RegExp(`^${e}$`).test(pth));
    expect(
      runsMiddleware("/fonts/private", widened),
      "a widened matcher leaves /fonts/private unauthenticated",
    ).toBe(false);
    expect(runsMiddleware("/fonts/private", middlewareMatchers())).toBe(true);
  });

  it("the mutations above are built from the LIVE matcher, not a fixture", () => {
    const live = middlewareMatchers();
    expect(live.length).toBe(1);
    for (const needle of [
      "fonts/LICENSE-Inter\\.txt$",
      "fonts/LICENSE-Fraunces\\.txt$",
      "fonts/LICENSE-InstrumentSans\\.txt$",
    ]) {
      expect(live[0], `the live matcher no longer contains ${needle}`).toContain(needle);
    }
  });
});

describe("the CSS variable contract is unchanged", () => {
  it("still exposes --font-inter, --font-fraunces and --font-marketing-sans", () => {
    expect(APP_FONTS).toMatch(/variable:\s*"--font-inter"/);
    expect(APP_FONTS).toMatch(/variable:\s*"--font-fraunces"/);
    expect(MARKETING_FONTS).toMatch(/variable:\s*"--font-marketing-sans"/);
  });

  it("the root layout applies both variables to <html>", () => {
    expect(moduleSpecifiers(LAYOUT)).toContain("./_fonts/app-fonts");
    expect(codeOnly(LAYOUT)).toMatch(/fraunces\s*\.\s*variable/);
    expect(codeOnly(LAYOUT)).toMatch(/inter\s*\.\s*variable/);
  });

  it("the marketing surface still gets its face from the marketing entry point", () => {
    expect(moduleSpecifiers(MARKETING_ENTRY)).toContain(
      "@/app/_fonts/marketing-fonts",
    );
    expect(MARKETING_ENTRY).toMatch(/export \{ marketingSans \}/);
  });
});

describe("the declared faces match what production rendered", () => {
  function weightsFor(src: string, file: string): string[] {
    const found = new Set<string>();
    const pattern = new RegExp(
      `path:\\s*"\\./${file.replace(/[.*+?^$()|[\]\\]/g, "\\$&")}",\\s*weight:\\s*"([^"]+)"`,
      "g",
    );
    for (const m of src.matchAll(pattern)) found.add(m[1]);
    return [...found].sort();
  }

  it("root Inter declares 400 and 500 only", () => {
    expect(weightsFor(APP_FONTS, "inter-latin.woff2")).toEqual(["400", "500"]);
  });

  it("marketing Instrument Sans declares 400, 500, 600 and 700 — one file each", () => {
    for (const weight of ["400", "500", "600", "700"]) {
      expect(
        weightsFor(MARKETING_FONTS, `instrument-sans-${weight}.woff2`),
        `instrument-sans-${weight}.woff2 must declare exactly weight ${weight}`,
      ).toEqual([weight]);
    }
    expect(codeOnly(MARKETING_FONTS)).not.toMatch(/inter-[a-z-]*\.woff2/);
    expect(MARKETING_FONTS).toMatch(/prop: "font-family", value: "Instrument Sans"/);
  });

  it("the authenticated app's faces are UNTOUCHED by the marketing swap", () => {
    expect(weightsFor(APP_FONTS, "inter-latin.woff2")).toEqual(["400", "500"]);
    expect(codeOnly(APP_FONTS)).not.toMatch(/instrument-sans/);
    expect(codeOnly(APP_FONTS)).not.toMatch(/Instrument Sans/);
  });

  it("Fraunces declares 400 and 700 in both normal and italic", () => {
    expect(weightsFor(APP_FONTS, "fraunces-latin.woff2")).toEqual(["400", "700"]);
    expect(weightsFor(APP_FONTS, "fraunces-italic-latin.woff2")).toEqual([
      "400",
      "700",
    ]);
    expect(APP_FONTS).toMatch(
      /"\.\/fraunces-italic-latin\.woff2", weight: "400", style: "italic"/,
    );
  });

  it("no face is declared as a variable weight RANGE", () => {
    expect(codeOnly(APP_FONTS)).not.toMatch(/weight:\s*"\d+\s+\d+"/);
    expect(codeOnly(MARKETING_FONTS)).not.toMatch(/weight:\s*"\d+\s+\d+"/);
  });

  it("keeps display:swap on every face", () => {
    const calls = (APP_FONTS + MARKETING_FONTS).match(/localFont\(\{/g) ?? [];
    const swaps = (APP_FONTS + MARKETING_FONTS).match(/display:\s*"swap"/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    expect(swaps.length).toBe(calls.length);
  });
});

describe("the marketing faces are declared in a separate module", () => {
  it("app-fonts.ts does not declare Inter 600 or 700", () => {
    const interWeights = new Set<string>();
    for (const m of APP_FONTS.matchAll(
      /path:\s*"\.\/inter-[^"]+\.woff2",\s*weight:\s*"([^"]+)"/g,
    )) {
      interWeights.add(m[1]);
    }
    expect([...interWeights].sort()).toEqual(["400", "500"]);
  });

  it("the root layout does not import the marketing font module", () => {
    expect(moduleSpecifiers(LAYOUT).join(" ")).not.toMatch(/marketing-fonts/);
    expect(moduleSpecifiers(APP_FONTS).join(" ")).not.toMatch(/marketing-fonts/);
  });
});
