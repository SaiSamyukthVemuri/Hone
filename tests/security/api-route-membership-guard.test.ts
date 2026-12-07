import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { MEMBERSHIP_CHECKED_BY_ROUTE } from "@/lib/supabase/middleware";

const MEMBERSHIP_GUARDS = [
  "getCurrentPractitionerWithStudio",
  "requirePractitionerWithStudio",
  "listActiveStudioMemberships",
];

function routeSource(pathname: string): string {
  return readFileSync(path.join(process.cwd(), "app", ...pathname.split("/").filter(Boolean), "route.ts"), "utf8");
}

describe("routes the middleware skips the membership read for check membership themselves", () => {
  it("the skip list is small and API-only", () => {
    expect(MEMBERSHIP_CHECKED_BY_ROUTE.size).toBeGreaterThan(0);
    expect(MEMBERSHIP_CHECKED_BY_ROUTE.size).toBeLessThanOrEqual(4);
    for (const p of MEMBERSHIP_CHECKED_BY_ROUTE) expect(p.startsWith("/api/")).toBe(true);
  });

  it.each([...MEMBERSHIP_CHECKED_BY_ROUTE])("%s imports and calls a membership guard", (pathname) => {
    const source = routeSource(pathname);
    const imported = (source.match(/import\s*\{([^}]*)\}\s*from\s*"@\/lib\/supabase\/queries"/) ?? [])[1] ?? "";
    const guard = MEMBERSHIP_GUARDS.find((g) => new RegExp(`\\b${g}\\b`).test(imported));
    expect(guard, `${pathname} must import one of ${MEMBERSHIP_GUARDS.join(", ")}`).toBeDefined();
    expect(source).toMatch(new RegExp(`await ${guard}\\(`));
  });
});
