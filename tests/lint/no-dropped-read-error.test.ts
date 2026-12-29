import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ESLint, RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";
import { noDroppedReadError, pruneRecorded, readsPlugin, recordGrowth } from "../../scripts/eslint/no-dropped-read-error.mjs";
const ROOT = path.resolve(__dirname, "../..");
const BASELINE_PATH = path.join(ROOT, "scripts/eslint/no-dropped-read-error.baseline.json");
const baseline: Record<string, string[]> = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));
const BASELINE_REL = "scripts/eslint/no-dropped-read-error.baseline.json";
const FIRST_MAIN_RECORD_COMMIT = "df64601d2940547d613a80cfe894c0f3964ebb0c";
const PRE_RECORD_MAIN_COMMIT = "7d099e3d4";
const RECORD_GROWTH_FIX =
  "the read-error record gained a site its target branch does not record: destructure `error` and handle it instead of recording the read";
const git = (...args: string[]) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 });
const recordAt = (sha: string): Record<string, string[]> => JSON.parse(git("show", `${sha}:${BASELINE_REL}`));
const hasRecord = (sha: string) => git("ls-tree", "--name-only", sha, "--", BASELINE_REL).trim() !== "";
function targetRecord(baseSha: string): Record<string, string[]> {
  return recordAt(hasRecord(baseSha) ? baseSha : FIRST_MAIN_RECORD_COMMIT);
}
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
    `async function f(s) { return (await s.from("t").select("*").throwOnError()).data; }`,
    `async function f(stripe) { return (await stripe.invoices.list()).data; }`,
    `async function f(s) { return (await s.rpc("x")).error; }`,
    `async function f(s, data) { return (await s.rpc("x"))[data]; }`,
    `async function f(s) { await s.from("t").delete().eq("id", 1).throwOnError(); }`,
    `async function f(s) { const { error } = await s.from("t").delete().eq("id", 1); if (error) throw error; }`,
    `async function f(cache) { await cache.delete("key"); }`,
    `async function f(s) { await s.from("t").delete().then(({ error }) => { if (error) throw error; }); }`,
  ],
  invalid: [
    {
      name: "683b4247a5: disconnect must not report success when the secret delete failed",
      code: `async function f(admin, id) {
        await admin.from("calendar_connection_secrets").delete().eq("connection_id", id);
      }`,
      errors: [{ messageId: "discardedDelete" }],
    },
    {
      name: "asserting a type around a read cannot hide dropped errors",
      code: `async function f(s) { const { data } = (await s["from"]("t").select("*")) as Result; }`,
      errors: [{ messageId: "dropped", data: { key: "data", site: 'f { data } from("t")' } }],
    },
    {
      name: "0398df2168: a failed override read must not fall through to default hours",
      code: `async function f(s, defaults) {
        return (await s.from("studio_availability_overrides").select("*").maybeSingle()).data ?? defaults;
      }`,
      errors: [{ messageId: "projected", data: { key: "data" } }],
    },
    {
      name: "an optional, type-asserted count projection",
      code: `async function f(s) { return (await s.rpc("x") as Result)?.["count"] ?? 0; }`,
      errors: [{ messageId: "projected", data: { key: "count" } }],
    },
    {
      name: "c2d586578: a failed session_blocks read became 'No recorded visits yet'",
      code: `async function f(supabase, id) {
        const { data: blocks } = await supabase
          .from("session_blocks")
          .select("id, session_id")
          .eq("client_id", id);
      }`,
      errors: [{ messageId: "dropped", data: { key: "data", site: 'f { data: blocks } from("session_blocks")' } }],
    },
    {
      name: "an rpc through a non-null admin client",
      code: `async function f(admin) { const { data } = await admin!.rpc("waitlist_invitation_booking_state", {}); }`,
      errors: [{ messageId: "dropped" }],
    },
    {
      name: "a head count read as zero",
      code: `async function f(s) { const { count } = await s.from("t").select("*", { count: "exact", head: true }); }`,
      errors: [{ messageId: "dropped", data: { key: "count", site: 'f { count } from("t")' } }],
    },
  ],
});
const ruleMessages = (results: ESLint.LintResult[]) =>
  results.flatMap((r) =>
    r.messages.filter((m) => m.ruleId === "hone-reads/no-dropped-read-error").map((m) => `${path.relative(ROOT, r.filePath)}: ${m.message}`),
  );
const staleSites = (results: ESLint.LintResult[]) =>
  results.flatMap((r) =>
    r.messages
      .filter((m) => m.ruleId === "hone-reads/no-dropped-read-error" && m.message.includes("no longer has"))
      .map((m) => ({ file: path.relative(ROOT, r.filePath).split(path.sep).join("/"), site: m.message.split("Site: ")[1] })),
  );
describe("recorded sites only shrink, and a recorded site never covers a new one", () => {
  const repoLint = new ESLint({ cwd: ROOT });
  it("every recorded file lints clean against its record: no new site, and no stale entry", async () => {
    const results = await repoLint.lintFiles(Object.keys(baseline));
    const messages = ruleMessages(results);
    if (process.env.READS_RATCHET_WRITE === "1") {
      const next = pruneRecorded(baseline, staleSites(results));
      writeFileSync(BASELINE_PATH, `${JSON.stringify(next, null, 2)}\n`);
    }
    expect(messages, "fix the new site; READS_RATCHET_WRITE=1 only removes stale entries, it never records a new one").toEqual([]);
  }, 60_000);
  const fixtureLint = (recorded: Record<string, string[]>) =>
    new ESLint({
      cwd: ROOT,
      overrideConfigFile: true,
      overrideConfig: [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tsParser },
          plugins: { "hone-reads": readsPlugin },
          rules: { "hone-reads/no-dropped-read-error": ["error", { recorded }] },
        },
      ],
    });
  const lintFixture = async (recorded: Record<string, string[]>, file: string, text: string) =>
    (await fixtureLint(recorded).lintText(text, { filePath: path.join(ROOT, file) }))[0];
  it("fixing one recorded site and adding a new read in the same file fails", async () => {
    const file = "fixtures/reads/fees.ts";
    const recorded = { [file]: ['updateFees { data: current } from("studios")'] };
    const before = `export async function updateFees(supabase: any) {
  const { data: current } = await supabase.from("studios").select("id");
  return current;
}
`;
    expect(ruleMessages([await lintFixture(recorded, file, before)])).toEqual([]);
    const swapped =
      before.replace("const { data: current }", "const { data: current, error: currentError }") +
      `export async function readFees(supabase: any) {
  const { data: fees } = await supabase.from("studio_fees").select("id");
  return fees;
}
`;
    const reports = ruleMessages([await lintFixture(recorded, file, swapped)]).map((m) => [
      m.includes("no longer has") ? "stale" : "new",
      m.split("Site: ")[1],
    ]);
    expect(reports.sort()).toEqual([
      ["new", 'readFees { data: fees } from("studio_fees")'],
      ["stale", 'updateFees { data: current } from("studios")'],
    ]);
  }, 60_000);
  it("removing a fixed site consumes only that file's occurrences, so untouched debt is never reported as new", async () => {
    const cancel = "fixtures/reads/cancel.ts";
    const manage = "fixtures/reads/manage.ts";
    const images = "fixtures/reads/images.ts";
    const shared = 'resolve { data: byColumn } from("appointments")';
    const twin = 'load { data } from("photos")';
    const resolveSource = `export async function resolve(admin: any) {
  const { data: byColumn } = await admin.from("appointments").select("id");
  return byColumn;
}
`;
    const imagesSource = `export async function load(admin: any) {
  const { data } = await admin.from("photos").select("id");
  const again = async () => {
    return 0;
  };
  {
    const { data } = await admin.from("photos").select("id");
    return [data, again];
  }
}
`;
    const recorded = { [cancel]: [shared], [manage]: [shared], [images]: [twin, twin] };
    for (const [file, text] of [[cancel, resolveSource], [manage, resolveSource], [images, imagesSource]] as const) {
      expect(ruleMessages([await lintFixture(recorded, file, text)]), file).toEqual([]);
    }
    const fixedCancel = resolveSource.replace("{ data: byColumn }", "{ data: byColumn, error: byColumnError }");
    const fixedImages = imagesSource.replace("const { data } =", "const { data, error: firstError } =");
    const stale = staleSites([await lintFixture(recorded, cancel, fixedCancel), await lintFixture(recorded, images, fixedImages)]);
    expect(stale).toEqual([
      { file: cancel, site: shared },
      { file: images, site: twin },
    ]);
    const next = pruneRecorded(recorded, stale);
    expect(next).toEqual({ [manage]: [shared], [images]: [twin] });
    const after = [
      await lintFixture(next, cancel, fixedCancel),
      await lintFixture(next, manage, resolveSource),
      await lintFixture(next, images, fixedImages),
    ];
    expect(ruleMessages(after), "no untouched site reads as new after pruning").toEqual([]);
  }, 60_000);
  it("the record may lose sites but never gain one, counted per file, site and occurrence", () => {
    const target = { "a.ts": ["f x", "f x", "g y"], "b.ts": ["h z"] };
    expect(recordGrowth(target, { "a.ts": ["f x", "g y"] })).toEqual([]);
    expect(recordGrowth(target, {})).toEqual([]);
    expect(recordGrowth(target, { ...target, "a.ts": [...target["a.ts"], "f x"] })).toEqual([
      { file: "a.ts", site: "f x", target: 2, proposed: 3 },
    ]);
    expect(recordGrowth(target, { ...target, "a.ts": ["f x", "f x", "g y", "k new"] })).toEqual([
      { file: "a.ts", site: "k new", target: 0, proposed: 1 },
    ]);
    expect(recordGrowth(target, { "a.ts": ["f x", "f x"], "b.ts": ["h z"], "c.ts": ["h z"] })).toEqual([
      { file: "c.ts", site: "h z", target: 0, proposed: 1 },
    ]);
  });
  it("the PR's record does not grow past its target branch's record (pull_request runs only)", () => {
    const eventPath = process.env.GITHUB_EVENT_PATH;
    if (process.env.GITHUB_EVENT_NAME !== "pull_request" || !eventPath || !existsSync(eventPath)) return;
    const pr = (JSON.parse(readFileSync(eventPath, "utf8")) as { pull_request: { base: { sha: string }; head: { sha: string } } })
      .pull_request;
    if (!hasRecord(pr.head.sha)) return;
    expect(recordGrowth(targetRecord(pr.base.sha), recordAt(pr.head.sha)), RECORD_GROWTH_FIX).toEqual([]);
  });
  const historyPresent = [PRE_RECORD_MAIN_COMMIT, FIRST_MAIN_RECORD_COMMIT].every((sha) => {
    try {
      git("cat-file", "-e", `${sha}^{commit}`);
      return true;
    } catch {
      return false;
    }
  });
  it.runIf(historyPresent || process.env.CI === "true")("a PR whose base predates the record is measured against the first record on main, which main contains", () => {
    expect(hasRecord(PRE_RECORD_MAIN_COMMIT)).toBe(false);
    git("merge-base", "--is-ancestor", FIRST_MAIN_RECORD_COMMIT, "HEAD");
    expect(targetRecord(PRE_RECORD_MAIN_COMMIT)).toEqual(recordAt(FIRST_MAIN_RECORD_COMMIT));
  });
  it("a file outside the record gets the rule as an error with no recorded sites", async () => {
    const config = await repoLint.calculateConfigForFile("lib/new-module.ts");
    const [severity, options] = config.rules["hone-reads/no-dropped-read-error"];
    expect(severity).toBe(2);
    expect(options.recorded["lib/new-module.ts"]).toBeUndefined();
  });
});
