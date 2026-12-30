import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { buildContentSecurityPolicy } from "@/lib/security/headers";

// An early press on Save does nothing until the page works. The typed answers stay, the next press saves them.
// app/layout.tsx does that for each form that leaves its sending to the page
// (tests/components/early-send.test.ts). This guard keeps every form in the reach of that one repair.

const ROOT = path.resolve(__dirname, "../..");
const SENT_BY_THE_BROWSER = [
  "app/(app)/clients/DirectoryControls.tsx",
  "app/(app)/financials/statement/quickbooks-export-form.tsx",
  "app/(app)/records/page.tsx",
  "app/(app)/settings/waitlist/over-invite/page.tsx",
  "app/(app)/settings/waitlist/search/page.tsx",
  "app/portal/verify/[token]/page.tsx",
  "components/pending-get-form.tsx",
];

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((entry) => {
    const file = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

function problems(file: string, source: string): string[] {
  if (!/<form\b|createElement|\.submit\(/.test(source)) return [];
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const say = (node: ts.Node, what: string) => found.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1} ${what}`);

  const meant = SENT_BY_THE_BROWSER.includes(file);
  function form(node: ts.JsxOpeningLikeElement) {
    const given = new Map<string, ts.JsxAttributeValue | undefined>();
    for (const attribute of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(attribute)) {
        if (!meant) say(node, "hides its attributes in a spread");
        return;
      }
      given.set(attribute.name.getText(tree), attribute.initializer);
    }
    const method = given.get("method");
    if (given.has("method")) {
      if (!method || !ts.isStringLiteral(method)) return say(node, "has a method that cannot be read here");
      if (method.text.toLowerCase() === "post") return;
      if (!meant) say(node, "is sent by the browser itself");
      return;
    }
    const action = given.get("action");
    if (action && (ts.isStringLiteral(action) || (ts.isJsxExpression(action) && action.expression && ts.isStringLiteralLike(action.expression))))
      return say(node, "is sent by the browser itself");
    if (!given.has("action") && !given.has("onSubmit")) say(node, "has neither an action nor onSubmit");
  }

  (function visit(node: ts.Node) {
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(tree) === "form") form(node);
    if (ts.isCallExpression(node)) {
      const [first] = node.arguments;
      if (/createElement$/.test(node.expression.getText(tree)) && first && ts.isStringLiteralLike(first) && first.text === "form") say(node, "is a form this guard cannot read");
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "submit" && node.arguments.length === 0) say(node, "sends a form past every handler, use requestSubmit()");
    }
    ts.forEachChild(node, visit);
  })(tree);
  return found;
}

describe("every form waits for the page's own code", () => {
  it("every form in the app is safe", () => {
    expect(["app", "components", "lib"].flatMap(sourceFiles).flatMap((file) => problems(file, readFileSync(path.join(ROOT, file), "utf8")))).toEqual([]);
  });

  it("every page of the app is drawn inside the root layout, which holds early sends", () => {
    const documents = sourceFiles("app").filter((file) => /<html\b/.test(readFileSync(path.join(ROOT, file), "utf8")));
    expect(documents).toEqual(["app/global-error.tsx", "app/layout.tsx"]);
    expect(readFileSync(path.join(ROOT, "app/global-error.tsx"), "utf8")).not.toMatch(/<form\b|<input\b|<textarea\b/);
  });

  it("the security rules of production let that line run; with a nonce or a hash it needs one too, or it stops in silence", () => {
    const scripts = buildContentSecurityPolicy({ env: "production", supabaseUrl: null }).split("; ").find((rule) => rule.startsWith("script-src "));
    expect(scripts).toContain("'unsafe-inline'");
    expect(scripts).not.toMatch(/nonce-|sha\d+-|strict-dynamic/);
  });

  it.each([
    ['<form onSubmit={save} method="get"><input name="email" /></form>', "is sent by the browser itself"],
    ['<form onSubmit={save} action="/save"><input name="email" /></form>', "is sent by the browser itself"],
    ["<form onSubmit={save} action={`/save`}><input name='email' /></form>", "is sent by the browser itself"],
    ["<form onSubmit={save} method={how}><input name='email' /></form>", "cannot be read"],
    ["<form {...props}><input name='email' /></form>", "hides its attributes"],
    ["<form><input name='email' /></form>", "neither an action nor onSubmit"],
    ["createElement('form', { onSubmit: save })", "cannot read"],
    ["formRef.current.submit()", "past every handler"],
  ])("catches %s", (source, problem) => {
    expect(problems("app/new/NewForm.tsx", `const x = ${source};`)).toEqual([expect.stringContaining(problem)]);
  });

  it.each([
    "<form onSubmit={save}><input name='email' /></form>",
    "<form action={saveAction}><input name='email' /></form>",
    '<form action="/export" method="post"><input name="email" /></form>',
    "formRef.current.requestSubmit()",
  ])("leaves %s alone", (source) => {
    expect(problems("app/new/NewForm.tsx", `const x = ${source};`)).toEqual([]);
  });
});
