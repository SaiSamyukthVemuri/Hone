import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const SCANNED = ["app", "components", "lib"];
const PORTAL_OWN = ["app/portal/", "lib/portal/"];
const NOT_LINKS = new Set(["app/robots.ts", "lib/supabase/middleware.ts", "lib/security/token-routes.ts", "lib/analytics/client-pages.ts"]);
const BARE_PORTAL = /["'`]\/portal(["'`#]|\?(?!studio=))/;

function files(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir)).flatMap((name) => {
    const rel = `${dir}/${name}`;
    if (statSync(path.join(ROOT, rel)).isDirectory()) return files(rel);
    return /\.(ts|tsx)$/.test(name) ? [rel] : [];
  });
}

describe("every portal link outside the portal names its studio or goes through a token route", () => {
  it("finds no bare /portal link or redirect in booking, token, intake, email or shared code", () => {
    const offenders = SCANNED.flatMap(files)
      .filter((f) => !PORTAL_OWN.some((p) => f.startsWith(p)) && !NOT_LINKS.has(f))
      .filter((f) => BARE_PORTAL.test(readFileSync(path.join(ROOT, f), "utf8")));
    expect(offenders).toEqual([]);
  });

  it("would catch the reschedule success link that reopened P1", () => {
    expect(BARE_PORTAL.test('href="/portal?view=appointments"')).toBe(true);
    expect(BARE_PORTAL.test('redirect("/portal")')).toBe(true);
    expect(BARE_PORTAL.test("`/portal?studio=${slug}`")).toBe(false);
    expect(BARE_PORTAL.test('"/portal/login?studio=s"')).toBe(false);
  });
});
