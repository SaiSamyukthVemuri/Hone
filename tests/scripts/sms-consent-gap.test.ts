import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { parseGapArgs, runGap } from "../../scripts/sms-consent-gap.mjs";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const WINDOW = ["--from", "2026-12-22T06:00:00Z", "--to", "2026-12-22T06:20:00Z"];

describe("parseGapArgs", () => {
  it("takes one studio and one window, and counts unless told to apply", () => {
    const ask = { studio: STUDIO, from: "2026-12-22T06:00:00Z", to: "2026-12-22T06:20:00Z" };
    expect(parseGapArgs(["--studio", STUDIO, ...WINDOW])).toEqual({ mode: "count", ...ask });
    expect(parseGapArgs(["--studio", STUDIO.toUpperCase(), ...WINDOW, "--apply"])).toEqual({ mode: "apply", ...ask });
  });
  it.each<[string, string[], RegExp]>([
    ["no studio", WINDOW, /--studio/],
    ["a studio that is no id", ["--studio", "cedar-lane", ...WINDOW], /--studio/],
    ["no end", ["--studio", STUDIO, "--from", "2026-12-22T06:00:00Z", "--apply"], /--to/],
    ["a time without a zone", ["--studio", STUDIO, "--from", "2026-12-22T06:00:00", "--to", "2026-12-22T06:20:00Z"], /--from/],
    ["a window that ends before it starts", ["--studio", STUDIO, "--from", "2026-12-22T07:00:00Z", "--to", "2026-12-22T06:00:00Z"], /before/],
    ["a database URL on the command line", ["--db-url=x", "--studio", STUDIO, ...WINDOW], /never taken/],
  ])("refuses %s", (_name, argv, message) => {
    expect(parseGapArgs(argv).error).toMatch(message);
  });
});

describe("runGap", () => {
  const fake = (missing: number, copied: number) => {
    const said: string[] = [];
    const query = async (text: string) => {
      said.push(text.trim().split(/\s+/).slice(0, 3).join(" "));
      if (text.includes("insert into")) return { rows: [{ copied }] };
      if (text.includes("consents_on_the_row")) return { rows: [{ consents_on_the_row: 3, no_usable_phone: 0, opted_out: 1, missing_from_the_ledger: missing }] };
      return { rows: [] };
    };
    return { said, client: { query } };
  };
  const ask = { studio: STUDIO, from: "a", to: "b" };
  it("counting opens a read-only transaction and writes nothing", async () => {
    const { said, client } = fake(2, 2);
    expect(await runGap(client, { mode: "count", ...ask })).toMatchObject({ missing_from_the_ledger: 2, copied: 0 });
    expect(said[0]).toBe("begin read only");
    expect(said.at(-1)).toBe("commit");
  });
  it("applying writes what it counted, and nothing when the two disagree", async () => {
    const agrees = fake(2, 2);
    expect(await runGap(agrees.client, { mode: "apply", ...ask })).toMatchObject({ copied: 2 });
    expect(agrees.said.at(-1)).toBe("commit");
    const differs = fake(2, 1);
    await expect(runGap(differs.client, { mode: "apply", ...ask })).rejects.toThrow(/nothing was written/);
    expect(differs.said.at(-1)).toBe("rollback");
  });
});
