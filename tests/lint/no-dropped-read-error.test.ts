import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ESLint, RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, expect, it } from "vitest";
import { noDroppedReadError, pruneRecorded, readsPlugin } from "../../scripts/eslint/no-dropped-read-error.mjs";

const ROOT = path.resolve(__dirname, "../..");
const BASELINE_PATH = path.join(ROOT, "scripts/eslint/no-dropped-read-error.baseline.json");
const baseline: Record<string, string[]> = JSON.parse(readFileSync(BASELINE_PATH, "utf8"));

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

  it("fixing one recorded site and adding a new read in the same file fails", async () => {
    const file = "app/(app)/settings/payments/fee-amounts-actions.ts";
    expect(baseline[file]).toEqual(['updateStudioFeeAmountsAction { data: current } from("studios")']);
    const swapped =
      readFileSync(path.join(ROOT, file), "utf8").replace(
        "const { data: current } = await supabase",
        "const { data: current, error: currentError } = await supabase",
      ) +
      '\nexport async function readFees(supabase: any) {\n  const { data: fees } = await supabase.from("studio_fees").select("id");\n  return fees;\n}\n';
    const [result] = await repoLint.lintText(swapped, { filePath: path.join(ROOT, file) });
    const reports = ruleMessages([result]).map((m) => [m.includes("no longer has") ? "stale" : "new", m.split("Site: ")[1]]);
    expect(reports.sort()).toEqual([
      ["new", 'readFees { data: fees } from("studio_fees")'],
      ["stale", 'updateStudioFeeAmountsAction { data: current } from("studios")'],
    ]);
  }, 60_000);

  it("removing a fixed site consumes only that file's occurrences, so untouched debt is never reported as new", async () => {
    const cancel = "app/cancel/[token]/actions.ts";
    const manage = "app/manage/[token]/actions.ts";
    const images = "app/(app)/clients/[id]/images/page.tsx";
    const photos = "app/(app)/clients/[id]/sessions/[sessionId]/session-photos.ts";
    const shared = 'resolveAppointmentIdFromToken { data: byColumn } from("appointments")';
    const storage = "<anonymous> { data } from(?)";
    // The two collisions: one site string recorded in two files, and two identical sites in one file.
    expect(baseline[cancel].filter((s) => s === shared)).toHaveLength(1);
    expect(baseline[manage]).toEqual([shared]);
    expect(baseline[images]).toEqual([storage, storage]);
    expect(baseline[photos]).toEqual([storage]);

    const cancelText = readFileSync(path.join(ROOT, cancel), "utf8");
    const imagesText = readFileSync(path.join(ROOT, images), "utf8");
    const fixedCancel = cancelText.replace(
      "const { data: byColumn } = await admin",
      "const { data: byColumn, error: byColumnError } = await admin",
    );
    // Fix only the first of the two identical storage reads.
    const fixedImages = imagesText.replace(
      "const { data } = await admin.storage",
      "const { data, error: signError } = await admin.storage",
    );
    expect(fixedCancel).not.toBe(cancelText);
    expect(fixedImages).not.toBe(imagesText);

    const [cancelResult] = await repoLint.lintText(fixedCancel, { filePath: path.join(ROOT, cancel) });
    const [imagesResult] = await repoLint.lintText(fixedImages, { filePath: path.join(ROOT, images) });
    const stale = staleSites([cancelResult, imagesResult]);
    expect(stale).toEqual([
      { file: cancel, site: shared },
      { file: images, site: storage },
    ]);

    const next = pruneRecorded(baseline, stale);
    expect(next[cancel]).toEqual(baseline[cancel].filter((s) => s !== shared));
    expect(next[manage]).toEqual([shared]);
    expect(next[images]).toEqual([storage]);
    expect(next[photos]).toEqual([storage]);
    const total = (record: Record<string, string[]>) => Object.values(record).reduce((n, sites) => n + sites.length, 0);
    expect(total(next)).toBe(total(baseline) - 2);

    // Linting against the pruned record reports nothing: no untouched site reads as new.
    const prunedLint = new ESLint({
      cwd: ROOT,
      overrideConfig: { rules: { "hone-reads/no-dropped-read-error": ["error", { recorded: next }] } },
    });
    const after = [
      ...(await prunedLint.lintText(fixedCancel, { filePath: path.join(ROOT, cancel) })),
      ...(await prunedLint.lintText(fixedImages, { filePath: path.join(ROOT, images) })),
      ...(await prunedLint.lintFiles([manage, photos])),
    ];
    expect(ruleMessages(after)).toEqual([]);
  }, 60_000);

  it("a file outside the record gets the rule as an error with no recorded sites", async () => {
    const config = await repoLint.calculateConfigForFile("lib/new-module.ts");
    const [severity, options] = config.rules["hone-reads/no-dropped-read-error"];
    expect(severity).toBe(2);
    expect(options.recorded["lib/new-module.ts"]).toBeUndefined();
  });
});
