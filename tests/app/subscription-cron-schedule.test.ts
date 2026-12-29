import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { billingRuntimeEnabled, isSelfServeCheckoutEnabled } from "@/lib/subscriptions/plans";

const ROOT = path.resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const VERCEL = JSON.parse(read("vercel.json")) as { crons?: { path: string; schedule: string }[] };
const kappa = JSON.parse(read("vercel.json")).buildCommand === "node scripts/verify-kappa-owner-acceptance.mjs && npm run build";
const byPath = new Map((VERCEL.crons ?? []).map((c) => [c.path, c.schedule]));
const CRON_DOC = read("docs/08_EMAIL_SMS_AND_CRON.md");

const IN_VERCEL: Record<string, string> = {
  "/api/cron/subscription-changes": "* * * * *",
  "/api/cron/subscription-emails": "*/5 * * * *",
  "/api/cron/subscription-retention": "30 3 * * *",
};

describe("subscription jobs have a scheduler", () => {
  for (const [route, schedule] of Object.entries(IN_VERCEL)) {
    if (kappa) {
      it(`${route} has no production scheduler on isolated Kappa`, () => {
        expect(VERCEL.crons).toEqual([]);
        expect(byPath.has(route)).toBe(false);
      });
      continue;
    }
    it(`${route} runs from vercel.json on "${schedule}"`, () => {
      expect(byPath.get(route)).toBe(schedule);
    });
  }

  it("each subscription job is documented as a Vercel Cron with its schedule", () => {
    for (const [route, schedule] of Object.entries(IN_VERCEL)) {
      const row = CRON_DOC.split("\n").find((l) => l.startsWith(`| \`${route}\``));
      expect(row).toContain(`Vercel Cron, \`vercel.json\`, \`${schedule}\``);
    }
  });

  for (const route of Object.keys(IN_VERCEL)) {
    it(`${route} refuses a request without the cron secret first`, () => {
      const rel = path.join("app", ...route.split("/").filter(Boolean), "route.ts");
      expect(existsSync(path.join(ROOT, rel))).toBe(true);
      expect(read(rel)).toMatch(/if \(!isAuthorizedCronRequest\((request|req)\)\) return new Response\(null, \{ status: 401 \}\)/);
    });
  }

  it("the billing jobs require an enabled runtime independent of public signup", () => {
    const off = { HONE_SELF_SERVE_CHECKOUT_ENABLED: "false" };
    expect(billingRuntimeEnabled(off)).toBe(false);
    const existing = { ...off, HONE_BILLING_RUNTIME_ENABLED: "true" };
    expect(billingRuntimeEnabled(existing)).toBe(true);
    expect(isSelfServeCheckoutEnabled(existing)).toBe(false);
    for (const name of ["subscription-changes", "subscription-emails"]) {
      expect(read(`app/api/cron/${name}/route.ts`)).toMatch(/if \(!billingRuntimeEnabled\(process\.env\)\) return/);
    }
  });
});
