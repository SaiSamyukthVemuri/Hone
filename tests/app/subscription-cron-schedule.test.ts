import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const VERCEL = JSON.parse(read("vercel.json")) as { crons?: { path: string; schedule: string }[] };
const byPath = new Map((VERCEL.crons ?? []).map((c) => [c.path, c.schedule]));
const CRON_DOC = read("docs/08_EMAIL_SMS_AND_CRON.md");

const IN_VERCEL: Record<string, string> = {
  "/api/cron/subscription-retention": "30 3 * * *",
};
const EXTERNAL: Record<string, string> = {
  "/api/cron/subscription-changes": "every minute",
  "/api/cron/subscription-emails": "every 5 min",
};

describe("subscription jobs have a scheduler", () => {
  for (const [route, schedule] of Object.entries(IN_VERCEL)) {
    it(`${route} runs daily from vercel.json on "${schedule}"`, () => {
      expect(byPath.get(route)).toBe(schedule);
    });
  }

  for (const [route, cadence] of Object.entries(EXTERNAL)) {
    it(`${route} is NOT in vercel.json: the plan rejects a sub-daily schedule`, () => {
      expect(byPath.has(route)).toBe(false);
    });
    it(`${route} is documented on the external scheduler, ${cadence}, with the cron secret`, () => {
      const row = CRON_DOC.split("\n").find((l) => l.startsWith(`| \`${route}\``) && /External scheduler/.test(l));
      expect(row).toBeDefined();
      expect(row).toContain(cadence);
      expect(row).toContain("Authorization: Bearer $CRON_SECRET");
    });
  }

  for (const route of [...Object.keys(IN_VERCEL), ...Object.keys(EXTERNAL)]) {
    it(`${route} refuses a request without the cron secret first`, () => {
      const rel = path.join("app", ...route.split("/").filter(Boolean), "route.ts");
      expect(existsSync(path.join(ROOT, rel))).toBe(true);
      expect(read(rel)).toMatch(/if \(!isAuthorizedCronRequest\((request|req)\)\) return new Response\(null, \{ status: 401 \}\)/);
    });
  }

  it("the billing jobs stay inert while self-serve billing is off", () => {
    for (const name of ["subscription-changes", "subscription-emails"]) {
      expect(read(`app/api/cron/${name}/route.ts`)).toMatch(/isSelfServeCheckoutEnabled\(process\.env\)/);
    }
  });
});
