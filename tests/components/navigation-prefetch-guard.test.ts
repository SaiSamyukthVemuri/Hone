import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// NAV-SPEED-01 (DESIGN.md): the client router cache never serves an
// out-of-date signed-in page, so nothing asks Next for a FULL prefetch.
// Read from the syntax tree, so spacing, quoting and optional calls cannot hide one.

const ROOT = process.cwd();
const SOURCE_DIRS = ["app", "components", "lib"];

function nameOf(node: ts.PropertyName | ts.JsxAttributeName): string | null {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function isQuietLiteral(expr: ts.Expression | undefined): boolean {
  if (!expr) return false;
  if (ts.isParenthesizedExpression(expr)) return isQuietLiteral(expr.expression);
  return expr.kind === ts.SyntaxKind.FalseKeyword || expr.kind === ts.SyntaxKind.NullKeyword;
}

function calleeName(expr: ts.Expression): string | null {
  if (ts.isPropertyAccessExpression(expr)) return expr.name.text;
  if (ts.isElementAccessExpression(expr) && ts.isStringLiteralLike(expr.argumentExpression)) {
    return expr.argumentExpression.text;
  }
  if (ts.isParenthesizedExpression(expr)) return calleeName(expr.expression);
  return null;
}

// Every full-prefetch request in one source file, as "line: form".
function fullPrefetchFindings(source: string, fileName = "fixture.tsx"): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const at = (node: ts.Node, form: string) =>
    found.push(`${file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1}: ${form}`);

  const visit = (node: ts.Node) => {
    if (ts.isJsxAttribute(node)) {
      const name = nameOf(node.name);
      if (name === "unstable_dynamicOnHover") at(node, "unstable_dynamicOnHover");
      if (name === "prefetch") {
        const init = node.initializer;
        if (!init) at(node, "bare prefetch");
        else if (ts.isStringLiteral(init)) at(node, `prefetch="${init.text}"`);
        else if (ts.isJsxExpression(init) && !isQuietLiteral(init.expression)) at(node, "prefetch={...}");
      }
    }
    if (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) {
      const name = nameOf(node.name);
      if (name === "unstable_dynamicOnHover") at(node, "unstable_dynamicOnHover");
      if (name === "dynamicOnHover") at(node, "dynamicOnHover");
      if (name === "prefetch" && !(ts.isPropertyAssignment(node) && isQuietLiteral(node.initializer))) {
        at(node, "prefetch: ...");
      }
    }
    if (ts.isCallExpression(node) && calleeName(node.expression) === "prefetch") at(node, "prefetch()");
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

const files = SOURCE_DIRS.flatMap((d) => sourceFiles(join(ROOT, d)));

describe("the full-prefetch detector", () => {
  const red: Array<[string, string]> = [
    ["unstable_dynamicOnHover prop", `<Link href="/a" unstable_dynamicOnHover />`],
    ["unstable_dynamicOnHover spread object", `const P = { unstable_dynamicOnHover: true };`],
    ["prefetch={true}", `<Link href="/a" prefetch={true} />`],
    ["prefetch: true", `router.push("/a", { prefetch: true });`],
    ["router.prefetch(", `router.prefetch("/a");`],
    ["dynamicOnHover config key", `const c = { experimental: { dynamicOnHover: true } };`],
    ["bare <Link prefetch>", `<Link href="/a" prefetch>a</Link>`],
    ["bare prefetch before another prop", `<Link prefetch href="/a" />`],
    ['prefetch="unstable_forceStale"', `<Link href="/a" prefetch="unstable_forceStale" />`],
    ['prefetch="auto"', `<Link href="/a" prefetch="auto" />`],
    ["router.prefetch?.(", `router.prefetch?.("/a");`],
    ["spaced router . prefetch (", `router . prefetch ("/a");`],
    ['router["prefetch"](', `router["prefetch"]("/a");`],
    ['quoted "dynamicOnHover": true', `const c = { experimental: { "dynamicOnHover": true } };`],
  ];
  for (const [label, code] of red) {
    it(`flags ${label}`, () => {
      expect(fullPrefetchFindings(code)).not.toEqual([]);
    });
  }

  it("does not flag prefetch={false}, prefetch={null} or a plain link", () => {
    expect(
      fullPrefetchFindings(
        `<><Link href="/a" prefetch={false} /><Link href="/b" prefetch={null} /><Link href="/c">c</Link></>`,
      ),
    ).toEqual([]);
  });

  it("does not flag the words in comments or strings", () => {
    expect(fullPrefetchFindings(`// router.prefetch("/a") and unstable_dynamicOnHover\nconst s = "prefetch";`)).toEqual([]);
  });
});

describe("no FULL prefetch of signed-in pages (NAV-SPEED-01)", () => {
  it("scans the app source", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain(join(ROOT, "app/(app)/PrimaryNavLink.tsx"));
  });

  it("next.config.ts leaves experimental.dynamicOnHover off", () => {
    expect(fullPrefetchFindings(readFileSync(join(ROOT, "next.config.ts"), "utf8"), "next.config.ts")).toEqual([]);
  });

  it("no link, router call or option asks for a full prefetch", () => {
    // Only a file that mentions the word can request one; parsing the rest is wasted time.
    const offenders = files.flatMap((f) => {
      const source = readFileSync(f, "utf8");
      if (!/prefetch|dynamicOnHover/i.test(source)) return [];
      return fullPrefetchFindings(source, f).map((hit) => `${relative(ROOT, f)}:${hit}`);
    });
    expect(offenders).toEqual([]);
  });
});
