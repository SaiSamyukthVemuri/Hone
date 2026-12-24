import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// HON-44: no server action inside the authenticated app shell is without an identity gate.
// A receptionist is a studio member but NOT a practitioner (migration 0216,
// studio_receptionists). Every route in app/(app) is reached only through
// resolveActivePractitionerMembership, which returns "none" for a receptionist,
// so a receptionist is refused by the throwing resolver and redirected by the
// route guard. The behaviour of the resolvers is proved in
// tests/app/invite-only-auth.test.ts and tests/lib/supabase/*.test.ts; the
// per-action role decisions in hon-44-owner-only-actions.test.ts and the
// settings tests.
//
// WHAT THIS ADDS: a server action is a public POST endpoint. If a new
// "use server" module under app/(app) forgets to resolve the practitioner, it
// is reachable by anyone who can craft the POST, receptionist included. This
// inventory fails on such a module unless it is listed below WITH its reason.
//
// WHAT IT DOES NOT PROVE: file-level only. It does not show the gate runs
// before every data access inside a file (the recording-stub tests do that for
// the money actions), and it does not read the role. It deliberately does NOT
// touch the payment_charge_attempts read held on 0254.

const REPO_ROOT = path.resolve(__dirname, "../..");
const APP_SHELL = "app/(app)";

const RESOLVERS = new Set(["getCurrentPractitionerWithStudio", "requirePractitionerWithStudio"]);

// A resolver must be CALLED. A name in an import or a comment is not a gate: removing every call while keeping the import must fail.
// Import-aware like server-render-identity-guard: the callee must be the imported
// binding (or its alias) from lib/supabase/queries, and a call is any
// CallExpression whose callee is that identifier.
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

// Files with no gate call, and why that is acceptable. A stale entry (file gone,
// or now gated) fails the guard, so this list can only shrink or be justified.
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

// HON-185: the selected studio is one browser-wide cookie, so a tab rendered for studio A could save
// into studio B after another tab switched. The single check point is the three resolvers: each
// compares the page studio the tab stamped with the session's studio and refuses before the action
// body runs. These pins keep that check in place, keep new code from reading the selection around
// it, and fail loudly if Next stops sending server actions the way the stamp relies on.
describe("HON-185: every staff resolver refuses a save from a tab rendered for another studio", () => {
  const read = (rel: string) => readFileSync(path.join(REPO_ROOT, rel), "utf8");
  const sourceFile = (rel: string) => ts.createSourceFile(rel, read(rel), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

  function functionBody(rel: string, name: string): ts.Block {
    let found: ts.Block | undefined;
    const visit = (n: ts.Node): void => {
      if (ts.isFunctionDeclaration(n) && n.name?.text === name && n.body) found = n.body;
      ts.forEachChild(n, visit);
    };
    visit(sourceFile(rel));
    expect(found, `${rel}: function ${name} not found`).toBeDefined();
    return found!;
  }

  function calls(node: ts.Node): string[] {
    const out: string[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) out.push(n.expression.text);
      ts.forEachChild(n, visit);
    };
    visit(node);
    return out;
  }

  // The refusal must come before the resolver hands the identity back to the action.
  function checksBeforeReturn(body: ts.Block, check: string): boolean {
    const statements = [...body.statements];
    const checkAt = statements.findIndex((s) => calls(s).includes(check));
    const returnAt = statements.findIndex((s) => ts.isReturnStatement(s));
    return checkAt !== -1 && returnAt !== -1 && checkAt < returnAt;
  }

  it("both practitioner resolvers run the page-studio refusal before returning", () => {
    for (const name of ["getCurrentPractitionerWithStudio", "requirePractitionerWithStudio"]) {
      expect(checksBeforeReturn(functionBody("lib/supabase/queries.ts", name), "refuseSwitchedStudio"), name).toBe(true);
    }
    const refuse = calls(functionBody("lib/supabase/queries.ts", "refuseSwitchedStudio"));
    expect(refuse).toEqual(expect.arrayContaining(["comparePageStudio", "readPageStudioStamp"]));
  });

  it("the desk resolver compares the page studio before returning", () => {
    const body = functionBody("lib/desk/guard.ts", "requireReceptionistWithStudio");
    expect(checksBeforeReturn(body, "comparePageStudio")).toBe(true);
    expect(calls(body)).toContain("readPageStudioStamp");
  });

  it("only the resolvers (and the other-studio notice, which writes nothing) read the selected studio", () => {
    const allowed = new Set(["lib/supabase/queries.ts", "lib/desk/guard.ts", "components/other-studio-record-notice.tsx"]);
    const readers = ["app", "lib", "components"]
      .flatMap((d) => files(path.join(REPO_ROOT, d)))
      .map((f) => path.relative(REPO_ROOT, f).split(path.sep).join("/"))
      .filter((rel) => rel !== "lib/supabase/selected-studio.ts" && read(rel).includes("readSelectedStudioId") && calls(sourceFile(rel)).includes("readSelectedStudioId"));
    expect(readers.filter((rel) => !allowed.has(rel)), "new code reads the selected studio around the page-studio check").toEqual([]);
  });

  it("each CSV export compares the page studio from its link and answers 409 on a mismatch", () => {
    const routes = files(path.join(REPO_ROOT, APP_SHELL))
      .map((f) => path.relative(REPO_ROOT, f).split(path.sep).join("/"))
      .filter((rel) => rel.endsWith("/export.csv/route.ts"));
    expect(routes).toHaveLength(7);
    for (const rel of routes) {
      const src = read(rel);
      expect(src, rel).toMatch(/getCurrentPractitionerWithStudio\(\{ pageStudioId: new URL\(request\.url\)\.searchParams\.get\(PAGE_STUDIO_PARAM\) \}\)/);
      expect(src, rel).toMatch(/error\.kind === "studio-switched"\) return refuse\(409, "studio_switched"\)/);
    }
  });

  it("the app and desk layouts render the guard that stamps the page studio", () => {
    expect(read("app/(app)/layout.tsx")).toMatch(/<PageStudioGuard[\s\S]{0,200}studioId=\{studio\.id\}/);
    expect(read("app/(desk)/layout.tsx")).toMatch(/<PageStudioGuard[\s\S]{0,200}studioId=\{identity\.studioId\}/);
    const guard = read("components/page-studio-guard.tsx");
    expect(guard).toMatch(/has\("Next-Action"\)/);
    expect(guard).toMatch(/headers\.set\(PAGE_STUDIO_HEADER, stamp\)/);
  });

  it("Next still sends a server action as a global fetch carrying Next-Action, and drops it on a forwarded redirect", () => {
    const next = (rel: string) => readFileSync(path.join(REPO_ROOT, "node_modules/next/dist", rel), "utf8");
    expect(next("client/components/app-router-headers.js")).toMatch(/const ACTION_HEADER = 'next-action';/);
    for (const variant of ["", "esm/"]) {
      const reducer = next(`${variant}client/components/router-reducer/reducers/server-action-reducer.js`);
      expect(reducer, `${variant}server-action-reducer`).toMatch(/await fetch\(state\.canonicalUrl, \{\s*method: 'POST',\s*headers: \{[\s\S]{0,120}ACTION_HEADER\]?: actionId/);
      const handler = next(`${variant}server/app-render/action-handler.js`);
      expect(handler, `${variant}action-handler`).toMatch(/forwardedHeaders\.delete\((_approuterheaders\.)?ACTION_HEADER\)/);
    }
  });
});
