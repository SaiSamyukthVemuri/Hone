import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const E2E_DIRS = ["e2e", "e2e-payment", "e2e-mobile", "e2e-google"];

function walk(dir: string): string[] {
  const abs = path.join(ROOT, dir);
  let out: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(abs);
  } catch {
    return [];
  }
  for (const e of entries) {
    const full = path.join(abs, e);
    if (statSync(full).isDirectory()) out = out.concat(walk(path.join(dir, e)));
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}

describe("payment E2E synchronizes on durable state, not transient copy", () => {
  const files = E2E_DIRS.flatMap(walk);

  it("finds the e2e sources (guards against a silently empty scan)", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it("no browser test waits on the transient 'Session payment prepared' banner", () => {
    const stripComments = (src: string) =>
      src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    const offenders = files.filter((f) =>
      /(getByText|locator|hasText|toHaveText|textContent)[\s\S]{0,80}session payment prepared/i.test(
        stripComments(readFileSync(f, "utf8")),
      ),
    );
    expect(
      offenders.map((f) => path.relative(ROOT, f)),
      "wait on the durable ready panel (expectPreparedDurable) instead",
    ).toEqual([]);
  });

  it("the shared helper exposes a durable prepared-state oracle", () => {
    const helper = readFileSync(
      path.join(ROOT, "e2e-payment/helpers/checkout-flow.ts"),
      "utf8",
    );
    expect(helper).toMatch(/export async function expectPreparedDurable/);
    expect(helper).toMatch(/Prepared \.\* not yet charged/i);
    expect(helper).toMatch(/\^run charge\$/i);
    const fn = helper.slice(
      helper.indexOf("export async function expectPreparedDurable"),
      helper.indexOf("export function sessionPaymentRegion"),
    );
    expect(fn).toMatch(/checkout with stripe/i);
    expect(fn).toMatch(/toHaveCount\(0\)/);
  });

  it("the session-detail oracle is scoped to the existing accessible region", () => {
    const helper = readFileSync(
      path.join(ROOT, "e2e-payment/helpers/checkout-flow.ts"),
      "utf8",
    );
    expect(helper).toMatch(/getByRole\("region", \{ name: "Session payment" \}\)/);
    const card = readFileSync(
      path.join(ROOT, "components/session-payment-prepare-card.tsx"),
      "utf8",
    );
    expect(card).toMatch(/aria-label="Session payment"/);
  });

  it("the product keeps the transient banner — only the test dependency is banned", () => {
    const card = readFileSync(
      path.join(ROOT, "components/session-payment-prepare-card.tsx"),
      "utf8",
    );
    expect(card).toMatch(/Session payment prepared\./);
    expect(card).toMatch(/prepareJustSucceeded && !activeAttempt/);
  });
});
