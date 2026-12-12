import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

// Shared scanner for the DESIGN.md source guards (design-*.test.ts).
//
// Every guard is a pure function over [repo-relative path, text] pairs, so each
// test can prove it is not vacuous by feeding it an inline fixture. Comments are
// removed before matching: DESIGN.md rules are about what ships, and source text
// legitimately NAMES a forbidden thing while explaining why it is absent.

export const ROOT = path.resolve(__dirname, "../..");

export type SourceFile = readonly [file: string, text: string];

const EXTENSIONS = new Set([".ts", ".tsx", ".css"]);
const IGNORED = new Set(["node_modules", ".next"]);

/** Every .ts/.tsx/.css file under the given repo-relative directories, as repo-relative paths. */
export function readSources(dirs: readonly string[]): SourceFile[] {
  const out: SourceFile[] = [];
  const walk = (abs: string) => {
    for (const entry of readdirSync(abs)) {
      if (IGNORED.has(entry)) continue;
      const full = path.join(abs, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (EXTENSIONS.has(path.extname(entry))) {
        out.push([path.relative(ROOT, full).split(path.sep).join("/"), readFileSync(full, "utf8")]);
      }
    }
  };
  dirs.forEach((d) => walk(path.join(ROOT, d)));
  return out.sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Text with comments blanked and everything else byte-for-byte as written. TS/TSX
 * goes through the TypeScript scanner, so a `//` inside a string or template (a
 * URL) is not mistaken for a comment and JSX `{/* *\/}` comments are dropped.
 */
export function codeOnly(file: string, text: string): string {
  if (file.endsWith(".css")) return text.replace(/\/\*[\s\S]*?\*\//g, " ");
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.JSX, text);
  let out = "";
  // Which `{` each `}` closes: an ordinary brace, or a `${` template substitution
  // whose `}` must be re-scanned so the rest of the template is not read as code.
  const braces: Array<"brace" | "template"> = [];
  let token = scanner.scan();
  while (token !== ts.SyntaxKind.EndOfFileToken) {
    if (token === ts.SyntaxKind.CloseBraceToken && braces.pop() === "template") {
      token = scanner.reScanTemplateToken(false);
    }
    if (token === ts.SyntaxKind.OpenBraceToken) braces.push("brace");
    if (token === ts.SyntaxKind.TemplateHead || token === ts.SyntaxKind.TemplateMiddle) braces.push("template");
    const comment =
      token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia;
    out += comment ? " " : scanner.getTokenText();
    token = scanner.scan();
  }
  return out;
}

/** Per-file count of matches of `pattern` (must be global) in comment-free code. */
export function countMatches(files: readonly SourceFile[], pattern: RegExp): Record<string, number> {
  const counts: Record<string, number> = {};
  const anywhere = new RegExp(pattern.source, pattern.flags.replace("g", ""));
  for (const [file, text] of files) {
    if (!anywhere.test(text)) continue; // cheap pre-filter; comments are stripped only for candidates
    const n = [...codeOnly(file, text).matchAll(pattern)].length;
    if (n > 0) counts[file] = n;
  }
  return counts;
}

/**
 * Shrink-only ratchet: one message per file whose count differs from the
 * allowlist. A rise names the fix; a fall or a vanished file asks for the
 * allowlist entry to be lowered or removed, so stale entries cannot linger.
 */
export function ratchetFaults(
  found: Record<string, number>,
  allowed: Record<string, number>,
  fix: string,
): string[] {
  const faults: string[] = [];
  for (const file of new Set([...Object.keys(found), ...Object.keys(allowed)])) {
    const is = found[file] ?? 0;
    const was = allowed[file] ?? 0;
    if (is > was) faults.push(`${file}: ${is} occurrence(s), allowlist permits ${was}. ${fix}`);
    else if (is < was) {
      faults.push(`${file}: allowlist permits ${was} but ${is} remain. Lower or remove this allowlist entry; it only shrinks.`);
    }
  }
  return faults.sort();
}
