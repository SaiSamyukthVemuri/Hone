import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}
const SOURCES = ["app", "lib", "components"].flatMap(files).map((p) => ({ p, src: readFileSync(p, "utf8") }));

describe("a care action has one application caller, behind an explicit Save", () => {
  it("only the chart's care action calls record_session_care_actions", () => {
    const callers = SOURCES.filter((f) => f.src.includes('"record_session_care_actions"')).map((f) => f.p);
    expect(callers).toEqual(["app/(app)/clients/[id]/sessions/[sessionId]/care-actions.ts"]);
  });

  it("only the Care provided section calls that action, and only from its save path", () => {
    const users = SOURCES.filter((f) => /saveCareProvidedAction/.test(f.src)).map((f) => f.p).sort();
    expect(users).toEqual([
      "app/(app)/clients/[id]/sessions/[sessionId]/care-actions.ts",
      "app/(app)/clients/[id]/sessions/[sessionId]/page.tsx",
    ]);
    const section = readFileSync("components/care-provided.tsx", "utf8");
    expect(section.match(/await action\(/g)).toHaveLength(1);
    expect(section).not.toMatch(/useEffect/);
  });

  it("no application code writes the care tables directly", () => {
    for (const f of SOURCES) {
      expect(f.src, f.p).not.toMatch(/from\("(session_care_actions|studio_care_shortcuts|session_care_action_requests)"\)[\s\S]{0,200}\.(insert|update|upsert|delete)\(/);
    }
  });
});
