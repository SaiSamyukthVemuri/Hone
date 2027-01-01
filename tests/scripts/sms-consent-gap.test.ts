import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { parseGapArgs, runGap } from "../../scripts/sms-consent-gap.mjs";

const STUDIO = "11111111-1111-4111-8111-111111111111";
const WINDOW = ["--from", "2026-12-22T06:00:00Z", "--to", "2026-12-22T06:20:00Z"];

describe("parseGapArgs", () => {
  it("takes one studio and one window and refuses the retired write mode", () => {
    const ask = { studio: STUDIO, from: "2026-12-22T06:00:00Z", to: "2026-12-22T06:20:00Z" };
    expect(parseGapArgs(["--studio", STUDIO, ...WINDOW])).toEqual({ mode: "count", ...ask });
    expect(parseGapArgs(["--studio", STUDIO.toUpperCase(), ...WINDOW])).toEqual({ mode: "count", ...ask });
    expect(parseGapArgs(["--studio", STUDIO, ...WINDOW, "--apply"])).toEqual({ error: expect.stringMatching(/read.only/) });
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
  it.each(["apply", "copy", undefined])("rejects mode %s even for a direct caller before touching the database", async (mode) => {
    const { client, said } = fake(2, 2);
    await expect(runGap(client, { mode, ...ask })).rejects.toThrow(/read.only/);
    expect(said).toEqual([]);
  });

  it("reports only a complete count and rolls back a failed read", async () => {
    const said: string[] = [];
    const client = { query: async (sql: string) => {
      said.push(sql);
      if (sql.includes("consents_on_the_row")) throw new Error("read failed");
      return { rows: [] };
    } };
    await expect(runGap(client, { mode: "count", ...ask })).rejects.toThrow("read failed");
    expect(said.at(-1)).toBe("rollback");
    expect(said.join(" ")).not.toMatch(/insert into|lock table|update public|delete from/i);
    expect(said.join(" ")).toContain("sms_client_consent_version");
  });
});
