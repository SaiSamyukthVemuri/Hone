import { describe, expect, it } from "vitest";
import { randomNanpTestNumber } from "../../../e2e/helpers/nanp-test-number";

// 0229 binds a campaign only to a NANP number: ^\+1[2-9][0-9]{2}[2-9][0-9]{6}$ (the exchange's first digit is 2-9). A seed that drew the
// exchange from 1_000_000..9_999_999 produced an exchange starting with 1 about one time in nine, and failed extended shard 4 of #1997.
const NANP_0229 = /^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/;

describe("randomNanpTestNumber", () => {
  it("always satisfies 0229's binding check, across many draws", () => {
    for (let i = 0; i < 20_000; i++) expect(randomNanpTestNumber("604")).toMatch(NANP_0229);
  });
  it("uses the given area code and varies the rest", () => {
    const seen = new Set(Array.from({ length: 200 }, () => randomNanpTestNumber("555")));
    expect([...seen].every((n) => n.startsWith("+1555"))).toBe(true);
    expect(seen.size).toBeGreaterThan(150);
  });
  it("refuses an area code 0229 would reject", () => {
    for (const bad of ["104", "60", "6045", "abc"]) expect(() => randomNanpTestNumber(bad)).toThrow();
  });
});

describe("no seed that binds a campaign draws its number by hand (source pin)", () => {
  it("the old 1_000_000..9_999_999 and padded 1e7 draws are gone from e2e/ and tests/db/", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const { join } = await import("node:path");
    const walk = (d: string): string[] =>
      readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : /\.ts$/.test(n) ? [join(d, n)] : []));
    const bad = /`\+1\d{3}\$\{String\(Math\.floor\(Math\.random\(\) \* (?:9_000_000\) \+ 1_000_000|1e7\)\)\.padStart\(7)/;
    const hits = [...walk("e2e"), ...walk("tests/db")].filter((f) => bad.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
    expect(bad.test("const n = `+1604${String(Math.floor(Math.random() * 9_000_000) + 1_000_000)}`;")).toBe(true);
  });
});
