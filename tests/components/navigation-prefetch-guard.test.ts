import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// NAV-SPEED-01 (DESIGN.md): the client router cache never serves an
// out-of-date signed-in page, so nothing asks Next for a FULL prefetch.

const ROOT = process.cwd();
const SOURCE_DIRS = ["app", "components", "lib"];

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

function offenders(pattern: RegExp): string[] {
  return files
    .filter((f) => pattern.test(readFileSync(f, "utf8")))
    .map((f) => relative(ROOT, f));
}

describe("no FULL prefetch of signed-in pages (NAV-SPEED-01)", () => {
  it("scans the app source", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain(join(ROOT, "app/(app)/PrimaryNavLink.tsx"));
  });

  it("next.config.ts leaves experimental.dynamicOnHover off", () => {
    const config = readFileSync(join(ROOT, "next.config.ts"), "utf8");
    expect(config).not.toMatch(/^\s*dynamicOnHover\s*:/m);
  });

  it("no link asks for a hover/touch full prefetch", () => {
    expect(offenders(/unstable_dynamicOnHover/)).toEqual([]);
  });

  it("no link or router call asks for a full prefetch", () => {
    expect(offenders(/prefetch=\{true\}|\bprefetch:\s*true\b|\.prefetch\(/)).toEqual([]);
  });
});
