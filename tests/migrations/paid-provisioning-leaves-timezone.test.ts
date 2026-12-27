import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildCensus } from "./helpers/function-census";

// The paid signup, another-studio purchase, restart and plan-change paths never set a studio's timezone. A new paid studio
// takes the column default and its owner confirms the real zone in onboarding; an existing studio's zone is never
// rewritten by buying, restarting or changing plan. If one of these paths starts writing the zone, this fails for review.
const DIR = "supabase/migrations";
const census = buildCensus(
  readdirSync(DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => ({ name, sql: readFileSync(`${DIR}/${name}`, "utf8") })),
);

const PROVISIONING = [
  "claim_hone_signup",
  "apply_hone_billing_invoice",
  "hone_finish_paid_attempt",
  "apply_hone_restart_invoice",
  "request_hone_subscription_change",
  "resolve_held_hone_signup",
];

function latest(name: string) {
  const defs = [...census.functions.values()].filter((f) => f.schema === "public" && f.name === name);
  expect(defs, name).not.toHaveLength(0);
  return defs;
}

describe("paid provisioning leaves the studio timezone alone", () => {
  it.each(PROVISIONING)("%s never names a timezone", (name) => {
    for (const def of latest(name)) expect(def.body, `${name} in ${def.file}`).not.toMatch(/timezone/i);
  });

  it.each(PROVISIONING)("%s never touches a studio's onboarding, so buying another studio leaves the first one's alone", (name) => {
    for (const def of latest(name)) expect(def.body, `${name} in ${def.file}`).not.toMatch(/studio_onboarding/i);
  });

  it("a new paid studio is inserted without a timezone, so it takes the default the owner must confirm", () => {
    const [finish] = latest("hone_finish_paid_attempt");
    const insert = /insert\s+into\s+public\.studios\s*\(([^)]*)\)/i.exec(finish.body);
    expect(insert, "hone_finish_paid_attempt inserts the studio").not.toBeNull();
    expect(insert![1]).toContain("onboarding_v2_enabled");
    expect(insert![1]).not.toMatch(/timezone/i);
  });

  it.each([
    "app/(app)/settings/subscription/actions.ts",
    "app/(auth)/no-access/checkout-action.ts",
    "app/api/billing/webhook/route.ts",
  ])("%s never writes a timezone", (file) => {
    expect(readFileSync(file, "utf8")).not.toMatch(/timezone/i);
  });
});
