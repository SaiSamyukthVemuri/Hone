import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// owner decision, 16 Dec 2026: Hone pays for transactional texting. No owner-pay path, price or payer switch may come back.
const ROOTS = ["lib/sms", "components/sms", "app/(app)/settings/integrations/text-messaging"];
const FORBIDDEN: ReadonlyArray<[string, RegExp]> = [
  ["payer switch", /HONE_SMS_SENDER_COST_PAYER/],
  ["pricing refusal", /pricing_not_confirmed/],
  ["dollar price", /\$\s?\d/],
];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

describe("texting setup never charges the owner", () => {
  const scanned = ROOTS.flatMap(files);

  it("scans every texting source root", () => {
    for (const root of ROOTS) expect(scanned.some((f) => f.startsWith(root)), root).toBe(true);
  });

  it.each(FORBIDDEN)("no %s in texting setup source", (_label, pattern) => {
    const hits = scanned.filter((f) => pattern.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });
});
