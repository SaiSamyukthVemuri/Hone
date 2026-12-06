import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ESLint, RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";
import { noDroppedReadError, readsPlugin } from "../../scripts/eslint/no-dropped-read-error.mjs";

const ROOT = path.resolve(__dirname, "../..");
const BASELINE_PATH = path.join(ROOT, "scripts/eslint/no-dropped-read-error.baseline.json");
const baseline: Record<string, number> = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));

RuleTester.describe = describe;
RuleTester.it = it;
const tester = new RuleTester({ languageOptions: { parser: tsParser } });

tester.run("no-dropped-read-error", noDroppedReadError, {
  valid: [
    `async function f(s) { const { data, error } = await s.from("t").select("*"); }`,
    `async function f(s) { const { data: rows, error: readError } = await s.rpc("x"); }`,
    `async function f(s) { const { error } = await s.from("t").insert({}); }`,
    `async function f(s) { const { data, ...rest } = await s.from("t").select("*"); }`,
    `async function f(s) { const { data } = await s.from("t").select("*").throwOnError(); }`,
    `async function f(stripe) { const { data } = await stripe.customers.list(); }`,
    `async function f(s) { const result = await s.from("t").select("*"); }`,
  ],
  invalid: [
    {
      name: "c2d586578: a failed session_blocks read became 'No recorded visits yet'",
      code: `async function f(supabase, id) {
        const { data: blocks } = await supabase
          .from("session_blocks")
          .select("id, session_id")
          .eq("client_id", id);
      }`,
      errors: [{ messageId: "dropped", data: { key: "data" } }],
    },
    {
      name: "an rpc through a non-null admin client",
      code: `async function f(admin) { const { data } = await admin!.rpc("waitlist_invitation_booking_state", {}); }`,
      errors: [{ messageId: "dropped" }],
    },
    {
      name: "a head count read as zero",
      code: `async function f(s) { const { count } = await s.from("t").select("*", { count: "exact", head: true }); }`,
      errors: [{ messageId: "dropped", data: { key: "count" } }],
    },
  ],
});

describe("existing sites only shrink", () => {
  it("every file keeps exactly its recorded count, and the record is lowered when a site is fixed", async () => {
    const eslint = new ESLint({
      cwd: ROOT,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.{ts,tsx}"],
          languageOptions: { parser: tsParser },
          plugins: { "hone-reads": readsPlugin },
          rules: { "hone-reads/no-dropped-read-error": "error" },
        },
      ],
    });
    const results = await eslint.lintFiles(Object.keys(baseline));
    const actual = Object.fromEntries(
      results
        .map((r) => [path.relative(ROOT, r.filePath), r.messages.filter((m) => m.ruleId).length] as const)
        .filter(([, n]) => n > 0)
        .sort(([a], [b]) => a.localeCompare(b)),
    );
    if (process.env.READS_RATCHET_WRITE === "1") writeFileSync(BASELINE_PATH, `${JSON.stringify(actual, null, 2)}\n`);
    expect(actual, "rerun with READS_RATCHET_WRITE=1 after fixing sites; a count may never grow").toEqual(baseline);
  }, 60_000);

  it("a file outside the record is linted with the rule as an error", async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const config = await eslint.calculateConfigForFile("lib/new-module.ts");
    expect(config.rules["hone-reads/no-dropped-read-error"]).toEqual([2]);
    for (const recorded of Object.keys(baseline)) {
      const rule = (await eslint.calculateConfigForFile(recorded)).rules["hone-reads/no-dropped-read-error"];
      expect(rule, `${recorded} is held by the count above, not by lint`).toBeUndefined();
    }
  }, 60_000);
});
