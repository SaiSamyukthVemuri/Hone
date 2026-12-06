import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";

const QUERIES_PATH = path.resolve(
  __dirname,
  "../../../lib/supabase/queries.ts",
);
const SOURCE = readFileSync(QUERIES_PATH, "utf8");

function helperBlock(): string {
  const match = SOURCE.match(
    /export async function getPastConfirmedAppointmentsForClient[\s\S]*?\n\}/,
  );
  if (!match) throw new Error("helper function not found in queries.ts");
  return match[0];
}

describe("getPastConfirmedAppointmentsForClient prefers the explicit FK", () => {
  it("exports a session-shape type carrying appointment_id alongside started_at", () => {
    const typeBlock =
      SOURCE.match(
        /export type KnownSessionForPastAppointmentDedup[\s\S]*?\};/,
      )?.[0] ?? "";
    expect(typeBlock).toMatch(/started_at:\s*string/);
    expect(typeBlock).toMatch(/appointment_id:\s*string\s*\|\s*null/);
  });

  it("the helper takes a ReadonlyArray of that shape", () => {
    const fn = helperBlock();
    expect(fn).toMatch(
      /knownSessions:\s*ReadonlyArray<KnownSessionForPastAppointmentDedup>/,
    );
  });

  it("collects a Set of explicit appointment_ids from the linked sessions", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/linkedAppointmentIds\s*=\s*new Set<string>\(\)/);
    expect(fn).toMatch(/linkedAppointmentIds\.add\(/);
  });

  it("excludes an appointment whose id is in the explicit-link set", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/if \(linkedAppointmentIds\.has\(a\.id\)\) return false/);
  });

  it("collects the proximity window only from unlinked sessions", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/unlinkedSessionStartMs/);
    expect(fn).toMatch(/if \(s\.appointment_id\) \{/);
    expect(fn).toMatch(/unlinkedSessionStartMs\.push\(/);
  });

  it("filters past appointments via the unlinked-only proximity bucket", () => {
    const fn = helperBlock();
    expect(fn).toMatch(
      /unlinkedSessionStartMs\.some\([\s\S]*?Math\.abs\([\s\S]*?\)\s*<=\s*TWO_HOURS_MS/,
    );
  });

  it("keeps the +/- 2 hour window (TWO_HOURS_MS = 2 * 60 * 60 * 1000)", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/TWO_HOURS_MS\s*=\s*2\s*\*\s*60\s*\*\s*60\s*\*\s*1000/);
  });

  it("still queries past confirmed appointments only (status=confirmed, starts_at<now)", () => {
    const fn = helperBlock();
    expect(fn).toMatch(/\.eq\(\s*["']status["']\s*,\s*["']confirmed["']\s*\)/);
    expect(fn).toMatch(/\.lt\(\s*["']starts_at["']\s*,\s*nowIso\s*\)/);
  });
});

describe("getPastConfirmedAppointmentsForClient is currently unused by app code", () => {
  it("has no caller in app/ or lib/ (outside queries.ts itself)", () => {
    const { readdirSync, readFileSync, statSync } =
      require("node:fs") as typeof import("node:fs");
    const repoRoot = path.resolve(__dirname, "../../..");
    const SCAN_ROOTS = ["app", "lib"];
    const SELF_EXCLUDE = "lib/supabase/queries.ts";
    const INCLUDE = new Set([".ts", ".tsx", ".js", ".jsx"]);
    const SKIP = new Set([
      "node_modules",
      ".next",
      ".git",
      "coverage",
      "tests",
    ]);
    const offenders: string[] = [];
    function walk(absDir: string) {
      let entries: string[];
      try {
        entries = readdirSync(absDir);
      } catch {
        return;
      }
      for (const entry of entries) {
        if (SKIP.has(entry)) continue;
        const full = path.join(absDir, entry);
        let s;
        try {
          s = statSync(full);
        } catch {
          continue;
        }
        if (s.isDirectory()) {
          walk(full);
          continue;
        }
        if (!s.isFile()) continue;
        if (!INCLUDE.has(path.extname(full))) continue;
        const rel = path.relative(repoRoot, full);
        if (rel === SELF_EXCLUDE) continue;
        let text: string;
        try {
          text = readFileSync(full, "utf8");
        } catch {
          continue;
        }
        if (/\bgetPastConfirmedAppointmentsForClient\s*\(/.test(text)) {
          offenders.push(rel);
        }
      }
    }
    for (const root of SCAN_ROOTS) walk(path.join(repoRoot, root));
    expect(offenders).toEqual([]);
  });
});
