import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
// Security: a "use server" module that does not resolve the practitioner is reachable by anyone who can craft the POST.
const REPO_ROOT = path.resolve(__dirname, "../..");
const APP_SHELL = "app/(app)";
const RESOLVERS = new Set(["getCurrentPractitionerWithStudio", "requirePractitionerWithStudio"]);
export function hasResolverCall(src: string): boolean {
  const sf = ts.createSourceFile("m.ts", src, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const bound = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause?.namedBindings) continue;
    if (!ts.isStringLiteral(st.moduleSpecifier) || !/lib\/supabase\/queries$/.test(st.moduleSpecifier.text)) continue;
    const nb = st.importClause.namedBindings;
    if (!ts.isNamedImports(nb)) continue;
    for (const el of nb.elements) {
      if (RESOLVERS.has((el.propertyName ?? el.name).text)) bound.add(el.name.text);
    }
  }
  if (bound.size === 0) return false;
  let called = false;
  const visit = (n: ts.Node): void => {
    if (called) return;
    if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && bound.has(n.expression.text)) {
      called = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return called;
}
const NO_GATE_EXCEPTIONS: Record<string, string> = {
  "app/(app)/dashboard/actions.ts":
    "signOut() only; it ends the caller's own session and reads no studio data.",
};
function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...files(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}
function isServerActionModule(src: string): boolean {
  return /^\s*(["'])use server\1;?/m.test(src.split("\n").slice(0, 12).join("\n"));
}
const actionModules = files(path.join(REPO_ROOT, APP_SHELL))
  .map((f) => ({ rel: path.relative(REPO_ROOT, f).split(path.sep).join("/"), src: readFileSync(f, "utf8") }))
  .filter((f) => isServerActionModule(f.src));
describe("HON-44: every app-shell server action module resolves the practitioner", () => {
  it("finds the action modules (the scan is not vacuous)", () => {
    expect(actionModules.length).toBeGreaterThan(20);
  });
  it("each one calls a practitioner resolver, or is a documented exception", () => {
    const ungated = actionModules
      .filter((m) => !hasResolverCall(m.src))
      .map((m) => m.rel)
      .filter((rel) => !(rel in NO_GATE_EXCEPTIONS));
    expect(ungated, "server action modules under app/(app) with no identity gate").toEqual([]);
  });
  it("no exception is stale: each listed file exists and still has no gate call", () => {
    for (const rel of Object.keys(NO_GATE_EXCEPTIONS)) {
      expect(existsSync(path.join(REPO_ROOT, rel)), `${rel} no longer exists; remove the exception`).toBe(true);
      const m = actionModules.find((a) => a.rel === rel);
      expect(m, `${rel} is no longer a server action module; remove the exception`).toBeDefined();
      expect(hasResolverCall(m!.src), `${rel} now has a gate call; remove the exception`).toBe(false);
    }
  });
});
describe("hasResolverCall: a call counts, a name does not", () => {
  const IMPORT = 'import { getCurrentPractitionerWithStudio } from "@/lib/supabase/queries";\n';
  it("a real call is a gate", () => {
    expect(hasResolverCall(IMPORT + "export async function a() { const { practitioner } = await getCurrentPractitionerWithStudio(); return practitioner; }")).toBe(true);
  });
  it("NEGATIVE CONTROL: an unused import is not a gate", () => {
    expect(hasResolverCall(IMPORT + "export async function a() { return 1; }")).toBe(false);
  });
  it("NEGATIVE CONTROL: the name in a comment or a string is not a gate", () => {
    expect(hasResolverCall(IMPORT + "// getCurrentPractitionerWithStudio()\nexport async function a() { return \"getCurrentPractitionerWithStudio()\"; }")).toBe(false);
  });
  it("NEGATIVE CONTROL: a same-named function that is not the imported resolver is not a gate", () => {
    expect(hasResolverCall("function getCurrentPractitionerWithStudio() {}\nexport async function a() { getCurrentPractitionerWithStudio(); }")).toBe(false);
  });
  it("an aliased import that is called is a gate", () => {
    expect(hasResolverCall('import { requirePractitionerWithStudio as who } from "@/lib/supabase/queries";\nexport async function a() { await who(); }')).toBe(true);
  });
});
