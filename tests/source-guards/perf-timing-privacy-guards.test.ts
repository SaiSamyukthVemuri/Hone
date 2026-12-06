import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "../..");
const MODULE_PATH = path.join(REPO_ROOT, "lib/observability/perf-timing.ts");
const MODULE_SOURCE = readFileSync(MODULE_PATH, "utf8");

const CALL_SITE_ROOTS = ["app", "lib", "components"];

const ENTRY_POINTS = new Set(["timed", "startPerfSpan"]);

const PERF_TIMING_MODULE = /(^|\/)perf-timing$/;

function parseSource(text: string, fileName: string): ts.SourceFile {
  return ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
     true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function eachNode(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => eachNode(child, visit));
}

type CallSite = {
  fn: string;
  argText: string;
  isStringLiteral: boolean;
};

function perfTimingBindings(sourceFile: ts.SourceFile): {
  local: Set<string>;
  namespaces: Set<string>;
} {
  const local = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !PERF_TIMING_MODULE.test(statement.moduleSpecifier.text)
    ) {
      continue;
    }
    const bindings = statement.importClause?.namedBindings;
    if (!bindings) continue;
    if (ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        const exported = (element.propertyName ?? element.name).text;
        if (ENTRY_POINTS.has(exported)) local.add(element.name.text);
      }
    } else if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    }
  }
  return { local, namespaces };
}

function indirectPerfTimingReferences(sourceFile: ts.SourceFile): string[] {
  const violations: string[] = [];
  eachNode(sourceFile, (node) => {
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      PERF_TIMING_MODULE.test(node.moduleSpecifier.text)
    ) {
      violations.push(`re-export: ${node.getText(sourceFile).slice(0, 120)}`);
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword
    ) {
      const specifier = node.arguments[0];
      if (
        specifier !== undefined &&
        ts.isStringLiteral(specifier) &&
        PERF_TIMING_MODULE.test(specifier.text)
      ) {
        violations.push(`dynamic import: ${specifier.text}`);
      }
    }
  });
  return violations;
}

function findCallSites(text: string, fileName = "sample.ts"): CallSite[] {
  return callSitesIn(parseSource(text, fileName));
}

function withLocalAliases(
  sourceFile: ts.SourceFile,
  callable: Set<string>,
): Set<string> {
  const resolved = new Set(callable);
  let changed = true;
  while (changed) {
    changed = false;
    eachNode(sourceFile, (node) => {
      if (
        !ts.isVariableDeclaration(node) ||
        !ts.isIdentifier(node.name) ||
        node.initializer === undefined ||
        !ts.isIdentifier(node.initializer)
      ) {
        return;
      }
      if (
        resolved.has(node.initializer.text) &&
        !resolved.has(node.name.text)
      ) {
        resolved.add(node.name.text);
        changed = true;
      }
    });
  }
  return resolved;
}

function callSitesIn(sourceFile: ts.SourceFile): CallSite[] {
  const { local, namespaces } = perfTimingBindings(sourceFile);
  const callable = withLocalAliases(
    sourceFile,
    new Set<string>([...ENTRY_POINTS, ...local]),
  );

  const found: CallSite[] = [];
  eachNode(sourceFile, (node) => {
    if (!ts.isCallExpression(node)) return;

    const callee = node.expression;
    let fn: string | null = null;
    if (ts.isIdentifier(callee) && callable.has(callee.text)) {
      fn = callee.text;
    } else if (
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      namespaces.has(callee.expression.text) &&
      ENTRY_POINTS.has(callee.name.text)
    ) {
      fn = `${callee.expression.text}.${callee.name.text}`;
    }
    if (fn === null) return;

    const arg = node.arguments[0];
    found.push({
      fn,
      argText: arg ? arg.getText(sourceFile) : "",
      isStringLiteral: arg !== undefined && ts.isStringLiteral(arg),
    });
  });
  return found;
}

type SourceFacts = {
  imports: string[];
  names: Set<string>;
};

function collectFacts(text: string, fileName: string): SourceFacts {
  const sourceFile = parseSource(text, fileName);
  const imports: string[] = [];
  const names = new Set<string>();
  eachNode(sourceFile, (node) => {
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    }
    if (ts.isIdentifier(node)) names.add(node.text);
    if (ts.isPropertyAccessExpression(node)) names.add(node.name.text);
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      if (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) {
        names.add(key.text);
      }
    }
  });
  return { imports, names };
}

function findTypeAlias(
  sourceFile: ts.SourceFile,
  name: string,
): ts.TypeAliasDeclaration | undefined {
  let found: ts.TypeAliasDeclaration | undefined;
  eachNode(sourceFile, (node) => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === name) found = node;
  });
  return found;
}

function findFunction(
  sourceFile: ts.SourceFile,
  name: string,
): ts.FunctionDeclaration | undefined {
  let found: ts.FunctionDeclaration | undefined;
  eachNode(sourceFile, (node) => {
    if (
      ts.isFunctionDeclaration(node) &&
      node.name !== undefined &&
      node.name.text === name
    ) {
      found = node;
    }
  });
  return found;
}

function firstParamTypeName(fn: ts.FunctionDeclaration): string | null {
  const param = fn.parameters[0];
  if (!param?.type || !ts.isTypeReferenceNode(param.type)) return null;
  return param.type.typeName.getText();
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const MODULE_FACTS = collectFacts(MODULE_SOURCE, "perf-timing.ts");
const MODULE_AST = parseSource(MODULE_SOURCE, "perf-timing.ts");

describe("perf-timing module source", () => {
  it("never reads the request path, headers, or cookies", () => {
    expect(MODULE_FACTS.imports).not.toContain("next/headers");
    for (const forbidden of ["headers", "cookies", "nextUrl", "pathname"]) {
      expect(
        MODULE_FACTS.names.has(forbidden),
        `perf-timing refers to \`${forbidden}\``,
      ).toBe(false);
    }
  });

  it("declares the span ids as one const array of string literals", () => {
    let declaration: ts.VariableDeclaration | undefined;
    eachNode(MODULE_AST, (node) => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === "PERF_SPAN_IDS"
      ) {
        declaration = node;
      }
    });
    expect(declaration, "PERF_SPAN_IDS not found").toBeTruthy();

    const initializer = (declaration as ts.VariableDeclaration).initializer;
    expect(
      initializer !== undefined && ts.isAsExpression(initializer),
      "PERF_SPAN_IDS must be declared `as const`",
    ).toBe(true);
    const asExpression = initializer as ts.AsExpression;
    expect(asExpression.type.getText(MODULE_AST)).toBe("const");

    const array = asExpression.expression;
    expect(ts.isArrayLiteralExpression(array)).toBe(true);
    const elements = (array as ts.ArrayLiteralExpression).elements;
    expect(elements.length).toBeGreaterThan(0);
    for (const element of elements) {
      expect(
        ts.isStringLiteral(element),
        `span id is not a string literal: ${element.getText(MODULE_AST)}`,
      ).toBe(true);
      expect((element as ts.StringLiteral).text).toMatch(/^[a-z-]+\.[a-z-]+$/);
    }
  });

  it("derives PerfSpanId from that array rather than restating it", () => {
    const alias = findTypeAlias(MODULE_AST, "PerfSpanId");
    expect(alias, "PerfSpanId declaration not found").toBeTruthy();
    expect((alias as ts.TypeAliasDeclaration).type.getText(MODULE_AST)).toBe(
      "(typeof PERF_SPAN_IDS)[number]",
    );
  });

  it("checks the span id at RUNTIME, not only at compile time", () => {
    expect(MODULE_FACTS.names.has("KNOWN_SPAN_IDS")).toBe(true);
    expect(MODULE_FACTS.names.has("isKnownSpan")).toBe(true);

    for (const entryPoint of ["timed", "startPerfSpan"]) {
      const fn = findFunction(MODULE_AST, entryPoint);
      expect(fn, `${entryPoint} not found`).toBeTruthy();
      expect(
        (fn as ts.FunctionDeclaration).getText(MODULE_AST),
        `${entryPoint} must reject an unknown span id`,
      ).toMatch(/if \(!isKnownSpan\(span\)\) \{/);
    }
  });

  it("accepts no free-text parameter on either public entry point", () => {
    const timedFn = findFunction(MODULE_AST, "timed");
    expect(timedFn, "timed() not found").toBeTruthy();
    expect((timedFn as ts.FunctionDeclaration).parameters).toHaveLength(2);
    expect(firstParamTypeName(timedFn as ts.FunctionDeclaration)).toBe(
      "PerfSpanId",
    );

    const bracketFn = findFunction(MODULE_AST, "startPerfSpan");
    expect(bracketFn, "startPerfSpan() not found").toBeTruthy();
    expect((bracketFn as ts.FunctionDeclaration).parameters).toHaveLength(1);
    expect(firstParamTypeName(bracketFn as ts.FunctionDeclaration)).toBe(
      "PerfSpanId",
    );
  });

  it("is server-only", () => {
    expect(MODULE_FACTS.imports).toContain("server-only");
  });

  it("is off unless explicitly enabled", () => {
    const fn = findFunction(MODULE_AST, "isPerfTimingEnabled");
    expect(fn, "isPerfTimingEnabled() not found").toBeTruthy();
    expect((fn as ts.FunctionDeclaration).getText(MODULE_AST)).toMatch(
      /return process\.env\.HONE_PERF_TIMING === "1";/,
    );
  });
});

describe("perf-timing call sites", () => {
  const files = CALL_SITE_ROOTS.flatMap((root) =>
    walk(path.join(REPO_ROOT, root)),
  ).filter((file) => file !== MODULE_PATH);

  const parsed = files.map((file) => ({
    relative: path.relative(REPO_ROOT, file),
    sourceFile: parseSource(readFileSync(file, "utf8"), file),
  }));

  const callSites = parsed.flatMap(({ relative, sourceFile }) =>
    callSitesIn(sourceFile).map((site) => ({ ...site, file: relative })),
  );

  it("is reached only by a direct, static import", () => {
    const offenders = parsed.flatMap(({ relative, sourceFile }) =>
      indirectPerfTimingReferences(sourceFile).map(
        (violation) => `${relative} — ${violation}`,
      ),
    );
    expect(
      offenders,
      "perf-timing must be imported directly; re-exporting or dynamically " +
        "importing it hides call sites from the guard below",
    ).toEqual([]);
  });

  it("finds the instrumented surfaces", () => {
    const surfaces = new Set(
      callSites
        .filter((site) => site.isStringLiteral)
        .map((site) => site.argText.replace(/["']/g, "").split(".")[0]),
    );
    expect(surfaces).toContain("shell");
    expect(surfaces).toContain("clients");
    expect(surfaces).toContain("client-profile");
    expect(surfaces).toContain("calendar");
    expect(surfaces).toContain("records");
  });

  it("passes a plain string-literal span name at every call site", () => {
    const offenders = callSites.filter(
      (site) =>
        !site.isStringLiteral ||
        !/^["'][a-z-]+\.[a-z-]+["']$/.test(site.argText),
    );
    expect(
      offenders,
      `non-literal perf span name(s): ${JSON.stringify(offenders)}`,
    ).toEqual([]);
  });
});

describe("comments and literals cannot hide a violation", () => {
  it("sees an executable interpolation on a comment-like template line", () => {
    const source = "const value = `\n  // ${headers()}\n`;";
    expect(collectFacts(source, "sample.ts").names.has("headers")).toBe(true);
  });

  it("sees a timing call hidden on a comment-like template line", () => {
    const source = "const value = `\n  // ${startPerfSpan(`${p}.domain`)}\n`;";
    const sites = findCallSites(source);
    expect(sites).toHaveLength(1);
    expect(sites[0].isStringLiteral).toBe(false);
  });

  it("sees code following a string that contains a comment delimiter", () => {
    expect(
      collectFacts('const value = "//" + headers();', "sample.ts").names.has(
        "headers",
      ),
    ).toBe(true);

    const sites = findCallSites(
      'const sep = "//"; startPerfSpan(`${p}.domain`);',
    );
    expect(sites).toHaveLength(1);
    expect(sites[0].isStringLiteral).toBe(false);
  });

  it("sees code following a regex literal containing a slash pair", () => {
    const sites = findCallSites(
      "const re = /a\\/\\/b/; startPerfSpan(spanFromRequest());",
    );
    expect(sites).toHaveLength(1);
    expect(sites[0].isStringLiteral).toBe(false);
  });

  it("sees a bracketed request-data read", () => {
    const facts = collectFacts('const p = req["pathname"];', "sample.ts");
    expect(facts.names.has("pathname")).toBe(true);
  });

  it("does not mistake prose for a call site or a read", () => {
    const source = [
      "// this file explains timed() and startPerfSpan() at length",
      "/**",
      ' * More prose about timed("a.b") and headers() and pathname.',
      " */",
      'timed("clients.domain", run);',
    ].join("\n");

    const sites = findCallSites(source);
    expect(sites).toHaveLength(1);
    expect(sites[0].isStringLiteral).toBe(true);
    expect(sites[0].argText).toBe('"clients.domain"');

    const facts = collectFacts(source, "sample.ts");
    expect(facts.names.has("headers")).toBe(false);
    expect(facts.names.has("pathname")).toBe(false);
  });

  it("does not mistake an ordinary string for a read", () => {
    const facts = collectFacts('const label = "pathname";', "sample.ts");
    expect(facts.names.has("pathname")).toBe(false);
  });

  it("sees a template-literal element-access key", () => {
    const facts = collectFacts("const p = req[`pathname`];", "sample.ts");
    expect(facts.names.has("pathname")).toBe(true);
  });
});

describe("call sites cannot evade the guard by how they are written", () => {
  const IMPORT = 'import { timed, startPerfSpan } from "@/lib/observability/perf-timing";\n';

  function firstSite(source: string) {
    const sites = findCallSites(source, "sample.ts");
    expect(sites).toHaveLength(1);
    return sites[0];
  }

  it("sees a call split across a newline before the parenthesis", () => {
    expect(firstSite(IMPORT + "timed\n(`${surface}.domain`, run);").isStringLiteral).toBe(
      false,
    );
  });

  it("sees a call with explicit type arguments", () => {
    expect(
      firstSite(IMPORT + "timed<Result>(`${surface}.domain`, run);").isStringLiteral,
    ).toBe(false);
  });

  it("sees an optional call", () => {
    expect(
      firstSite(IMPORT + "timed?.(`${surface}.domain`, run);").isStringLiteral,
    ).toBe(false);
  });

  it("sees a call with a comment between callee and parenthesis", () => {
    expect(
      firstSite(IMPORT + "timed /* still a call */ (`${surface}.domain`, run);")
        .isStringLiteral,
    ).toBe(false);
  });

  it("resolves an aliased import", () => {
    const source =
      'import { timed as measure } from "@/lib/observability/perf-timing";\n' +
      "measure(`${surface}.domain`, run);";
    const site = firstSite(source);
    expect(site.fn).toBe("measure");
    expect(site.isStringLiteral).toBe(false);
  });

  it("resolves an aliased bracket import", () => {
    const source =
      'import { startPerfSpan as begin } from "@/lib/observability/perf-timing";\n' +
      "begin(spanFromRequest());";
    expect(firstSite(source).fn).toBe("begin");
  });

  it("resolves a namespace import", () => {
    const source =
      'import * as perf from "@/lib/observability/perf-timing";\n' +
      "perf.timed(`${surface}.domain`, run);";
    const site = firstSite(source);
    expect(site.fn).toBe("perf.timed");
    expect(site.isStringLiteral).toBe(false);
  });

  it("does not claim an unrelated namespace call", () => {
    const source =
      'import * as other from "@/lib/something-else";\n' +
      "other.timed(`${surface}.domain`, run);";
    expect(findCallSites(source, "sample.ts")).toEqual([]);
  });

  it("detects an aliased re-export, the one chain binding resolution cannot follow", () => {
    const barrel =
      'export { timed as measure } from "@/lib/observability/perf-timing";';
    expect(
      indirectPerfTimingReferences(parseSource(barrel, "barrel.ts")),
    ).toHaveLength(1);

    const caller =
      'import { measure } from "@/lib/observability";\n' +
      "measure(`${surface}.domain`, run);";
    expect(findCallSites(caller, "caller.ts")).toEqual([]);
  });

  it("follows a local alias assignment", () => {
    const source =
      'import { timed } from "@/lib/observability/perf-timing";\n' +
      "const measure = timed;\n" +
      "measure(`${surface}.domain`, run);";
    const site = firstSite(source);
    expect(site.fn).toBe("measure");
    expect(site.isStringLiteral).toBe(false);
  });

  it("follows a chain of local aliases", () => {
    const source =
      'import { startPerfSpan } from "@/lib/observability/perf-timing";\n' +
      "const a = startPerfSpan;\n" +
      "const b = a;\n" +
      "b(spanFromRequest());";
    expect(firstSite(source).fn).toBe("b");
  });

  it("does not claim an alias of something unrelated", () => {
    const source =
      'import { somethingElse } from "@/lib/other";\n' +
      "const measure = somethingElse;\n" +
      "measure(`${surface}.domain`, run);";
    expect(findCallSites(source, "sample.ts")).toEqual([]);
  });

  it("detects a star re-export", () => {
    const barrel = 'export * from "@/lib/observability/perf-timing";';
    expect(
      indirectPerfTimingReferences(parseSource(barrel, "barrel.ts")),
    ).toHaveLength(1);
  });

  it("detects a dynamic import", () => {
    const source =
      'const { timed: measure } = await import("@/lib/observability/perf-timing");';
    expect(
      indirectPerfTimingReferences(parseSource(source, "sample.ts")),
    ).toHaveLength(1);
  });

  it("does not flag an unrelated re-export or dynamic import", () => {
    const source = [
      'export { getRequiredAppOrigin as getAppOrigin } from "@/lib/app-origin";',
      'export * from "./job-result";',
      'const mod = await import("@/lib/supabase/admin-server");',
    ].join("\n");
    expect(
      indirectPerfTimingReferences(parseSource(source, "sample.ts")),
    ).toEqual([]);
  });
});
