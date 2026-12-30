import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import { specsForGroups, browserShardTotal, TARGETED_SPECS_PER_SHARD, BROWSER_GROUPS, EXTENDED_SHARDS, BROWSER_WORKERS } from "../../scripts/browser-groups.mjs";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";

const ALL_EXTENDED = `[${Array.from({ length: EXTENDED_SHARDS }, (_: unknown, i: number) => i + 1).join(",")}]`;
/** `1/N` ... `N/N` for a shard total. */
const shardArgs = (total: number) => Array.from({ length: total }, (_, i) => `${i + 1}/${total}`);

// ===========================================================================
// THE TARGETED BROWSER LANE IS SPLIT, AND THE SPLIT LOSES NOTHING
// ===========================================================================
//
// WHAT THIS EXISTS TO PREVENT. Re-sharding a lane to fit a time budget is a
// change that can silently REDUCE coverage: drop a shard from the matrix, get
// the divisor wrong, or shard a spec list that was assembled differently from
// the one the runner receives, and CI gets faster because it is testing less.
// The failure is invisible — every check goes green, and the tests that stopped
// running stop reporting.
//
// So this does not assert that sharding "works". It runs the real Playwright
// selection for the real worst-case targeted spec set and compares TEST
// IDENTITIES: the union of the shards must equal the unsharded run exactly, and
// the shards must not overlap.
//
// WHY THE WORST CASE IS THE RIGHT CASE. `booking` + `owner_admin` + `smoke` is
// the selection that breached the budget — 36 specs, 213 tests. Any smaller
// selection is a subset of the same mechanism.
//
// SATURATE THEN SHARD. Each shard now runs two passes: everything except
// `@exclusive` on BROWSER_WORKERS workers, then (shard 1 only) the `@exclusive`
// specs alone on one worker. The identity checked below is over BOTH passes.
//
// COST: a handful of `--list` invocations, no browser launched, no webServer started.

const ROOT = path.resolve(__dirname, "../..");

/** The spec set the workflow would select for the diff that breached the cap. */
function targetedSpecs(): string[] {
  const out = execFileSync(
    "node",
    [
      "-e",
      `import("./scripts/browser-groups.mjs").then((m) => {
         const r = m.selectBrowserGroups(["lib/booking/waitlist-invitation.ts","components/waitlist/invite-composer.tsx"]);
         process.stdout.write(m.specsForGroups(r.groups).map((s) => "e2e/" + s).join("\\n"));
       });`,
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  return out.split("\n").filter(Boolean);
}

/**
 * A environment Playwright's config will agree to load.
 *
 * `playwright.config.ts` imports `e2e/helpers/local-env.ts`, which calls
 * `refuseHostedOverrides()` AT MODULE SCOPE and throws if any Supabase URL in
 * the environment looks hosted — or merely fails to look local. That guard is
 * right and is not being weakened here: this test only ever asks Playwright to
 * LIST tests, and it must not be able to reach a real database to do it.
 *
 * IT IS ALSO THE REASON THIS TEST FAILED IN CI AND PASSED LOCALLY. The `validate`
 * job sets `NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co"` at job
 * level (ci.yml), `npm test` inherits it, and the guard refused. A dev shell has
 * no such variable, so the failure was invisible until CI ran it.
 */
function localOnlyEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of [
    "SUPABASE_DB_URL",
    "HONE_LOCAL_DB_URL",
    "E2E_SUPABASE_URL",
    "STRIPE_SECRET_KEY",
    "STRIPE_ALLOW_LIVE_MODE",
  ]) {
    delete env[name];
  }
  env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
  return env;
}

/** Every test id Playwright would run for `specs`, optionally sharded. */
function listTests(specs: string[], shard?: string, extraArgs: string[] = []): string[] {
  const args = ["playwright", "test", ...specs, "--list", "--reporter=list"];
  if (shard) args.push(`--shard=${shard}`);
  args.push(...extraArgs);
  const out = execFileSync("npx", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: localOnlyEnv(),
  });
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("[") && l.includes("›"))
    .sort();
}

const CI_YML = readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");

describe("the targeted browser lane's shard count is stated consistently", () => {
  // The matrix and the divisor are two statements of one number, three hundred
  // lines apart. The extended lane already carries that risk with its `4`; this
  // pins BOTH lanes rather than adding a second unpinned pair.
  it("the matrix and the --shard divisor come from ONE derived value", () => {
    // THEY USED TO BE TWO LITERALS THAT HAPPENED TO AGREE, and this test
    // compared them. A literal divisor cannot track a capped matrix, so both
    // now derive from `shardTotal` and the agreement is structural rather than
    // coincidental.
    expect(
      CI_YML,
      "the matrix no longer enumerates from the derived shard total",
    ).toContain("`browser_shards=[${Array.from({ length: shardTotal }, (_, i) => i + 1).join(\",\")}]`");
    expect(CI_YML, "the shard total is not published as an output").toContain(
      "`browser_shard_total=${shardTotal}`",
    );
    expect(
      CI_YML,
      "a step output not surfaced on the job resolves empty downstream",
    ).toContain("browser_shard_total: ${{ steps.browser.outputs.browser_shard_total }}");
    // BOTH lanes divide by that same published value, never a number. Extended
    // used to run a literal `/4`; one command now serves both lanes (targeted
    // passes its selection in SPECS), so no lane can keep a literal.
    const parallelCmd = CI_YML.slice(CI_YML.indexOf("npx playwright test ${SPECS} --shard="));
    const parallelLine = parallelCmd.slice(0, parallelCmd.indexOf("\n"));
    expect(parallelLine, "the divisor is not the derived total").toContain(
      "--shard=${{ matrix.shard }}/${SHARD_TOTAL} --workers=${WORKERS} --grep-invert @exclusive",
    );
    expect(CI_YML, "a divisor is a literal again").not.toMatch(/--shard=\$\{\{ matrix\.shard \}\}\/\d/);
    expect(CI_YML).toContain('SPECS="${{ needs.changes.outputs.browser_specs }}"');
  });

  it("the targeted lane NEVER launches more shards than it has spec files", () => {
    // THE DEFECT THIS PINS, and it was reachable rather than theoretical.
    // `playwright.config.ts` sets `fullyParallel: false`, so Playwright shards
    // BY FILE. The lane launched a fixed three, and `smoke`, `marketing`,
    // `responsive` and `google` are each TWO spec files -- so four of the ten
    // groups handed shard 3/3 nothing, which exits "No tests found", fails the
    // matrix child and blocks the REQUIRED aggregator for a reason unrelated to
    // the diff.
    expect(CI_YML).toContain(
      "const shardTotal = m.browserShardTotal({ extended, specCount: specs ? specs.length : 0 });",
    );

    // Proved over EVERY group, and every union of groups up to the whole
    // suite, rather than the one that was reported.
    const shards = (specCount: number) => browserShardTotal({ extended: false, specCount });
    for (const group of Object.keys(BROWSER_GROUPS)) {
      const files = specsForGroups([group]).length;
      expect(files, `${group} selects no specs`).toBeGreaterThan(0);
      expect(
        shards(files),
        `${group} has ${files} spec file(s) but would launch ${shards(files)} shards`,
      ).toBeLessThanOrEqual(files);
    }
    for (let files = 1; files <= specsForGroups(Object.keys(BROWSER_GROUPS)).length; files++) {
      expect(shards(files), `${files} spec file(s)`).toBeLessThanOrEqual(files);
      expect(shards(files), `${files} spec file(s)`).toBeGreaterThanOrEqual(1);
    }
  });

  it("a large targeted selection never gets more shards than extended, and its per-shard budget scales with workers", () => {
    // Run 47455959776 (#1563): 111 specs on three shards, ~37 each, at ONE
    // worker. Shard 1 was cut at its 19 min ceiling on both attempts with all
    // 134 of its tests passed, so #1563 gave it a 4th shard. Saturate then
    // shard: the second worker carries that load instead (25 specs per worker),
    // targeted never exceeds extended (now 3), and the targeted ceiling is
    // sized to the 3-shard load (tests/ci/ci-config.test.ts).
    expect(TARGETED_SPECS_PER_SHARD).toBe(25 * BROWSER_WORKERS);
    const shards = (specCount: number) => browserShardTotal({ extended: false, specCount });
    // Saturate first: a selection that fits one saturated runner gets ONE runner, not three paying setup each.
    for (const [files, want] of [[1, 1], [3, 1], [28, 1], [50, 1], [51, 2], [100, 2], [101, 3], [111, 3], [191, 3]] as const) expect(shards(files), `${files} specs`).toBe(want);
    for (let files = 1; files <= 400; files++) {
      // Never more runners than the whole suite gets.
      expect(shards(files), `${files} specs`).toBeLessThanOrEqual(
        browserShardTotal({ extended: true, specCount: files }),
      );
      expect(shards(files), `${files} specs`).toBeLessThanOrEqual(EXTENDED_SHARDS);
      // Within that cap, no shard carries more than its per-shard budget.
      if (files <= EXTENDED_SHARDS * TARGETED_SPECS_PER_SHARD) {
        expect(
          files / shards(files),
          `${files} specs put more than ${TARGETED_SPECS_PER_SHARD} on a shard`,
        ).toBeLessThanOrEqual(TARGETED_SPECS_PER_SHARD);
      }
    }
  });

  it("the extended lane runs exactly EXTENDED_SHARDS (3), whatever the spec count", () => {
    // Extended runs the whole suite, which is never fewer files than shards, so
    // the cap cannot reduce it. 4 -> 3 with BROWSER_WORKERS (2) per runner.
    expect(EXTENDED_SHARDS).toBe(3);
    for (const specCount of [0, 1, 111, 500]) {
      expect(browserShardTotal({ extended: true, specCount })).toBe(EXTENDED_SHARDS);
    }
    expect(specsForGroups(Object.keys(BROWSER_GROUPS)).length).toBeGreaterThanOrEqual(EXTENDED_SHARDS);
  });

  it("no shard of the parallel pass is ever empty once @exclusive specs are skipped", () => {
    // Pass A runs with `--grep-invert @exclusive`, so a selection whose ONLY
    // files beyond the shard count were @exclusive would hand a shard nothing
    // and fail "No tests found". Every selection adds `smoke`, so check every
    // group plus smoke, and the whole suite.
    const exclusive = exclusiveSpecs();
    expect(exclusive.length, "at least one @exclusive spec exists").toBeGreaterThan(0);
    const selections = [...Object.keys(BROWSER_GROUPS).map((g) => [g, "smoke"]), Object.keys(BROWSER_GROUPS)];
    for (const groups of selections) {
      const specs = specsForGroups(groups);
      const parallel = specs.filter((s: string) => !exclusive.includes(s)).length;
      expect(parallel, groups.join("+")).toBeGreaterThanOrEqual(browserShardTotal({ extended: false, specCount: specs.length }));
    }
  });

  it("measured cold setup and augmented native ceilings keep targeted coverage unchanged", () => {
    // run39713000378: setup12–12.6min, zero observed browser assertions failed.
    // Ceilings are not performance targets; retain all four shards and tests.
    // Targeted 19 -> 30 with saturate-then-shard (ci-config.test.ts derives it).
    expect(CI_YML).toContain(
      "timeout-minutes: ${{ (github.event.pull_request.head.repo.full_name == github.repository && github.base_ref == 'ops/kappa-integrated-2248' && github.head_ref == 'ops/kappa-verify-chart-1229') && ((needs.changes.outputs.browser_extended == 'true' || contains(needs.changes.outputs.browser_specs, 'machine-create-mode-journey.spec.ts')) && 36 || 33) || (needs.changes.outputs.browser_extended == 'true' || contains(needs.changes.outputs.browser_specs, 'machine-create-mode-journey.spec.ts')) && 35 || (github.event.pull_request.head.repo.full_name == github.repository && github.head_ref == 'kappa/combined-2f4d62dabea18cc7') && 31 || 30 }}",
    );
    expect(CI_YML).toContain("run39713000378");
    expect(CI_YML).toContain("mobile:3 observed passes");
    expect(CI_YML).toContain("target <15 min per shard");
    expect(CI_YML).toContain("target <25 min per shard");
  });
});

describe("the step that emits the matrix actually RUNS", () => {
  // THIS TEST EXISTS BECAUSE EVERY OTHER ASSERTION ABOUT ci.yml IS A REGEX.
  //
  // Text matching proves the file SAYS the right thing. It cannot prove the
  // file WORKS, and the gap between those is not academic: the step below is a
  // `node -e '…'` inside a SINGLE-QUOTED shell string, so one apostrophe in a
  // comment ends the quote and the script dies with `SyntaxError: Unexpected
  // end of input`. That happened — a comment containing "lane's" was added in
  // this very change, every text assertion stayed green, and CI failed at the
  // first job with browser coverage unprovable and the required check failing
  // closed behind it.
  //
  // So this extracts the step's real `run:` body and executes it through bash,
  // with the same quoting the runner uses. A shell-quoting break now fails here
  // rather than on a runner ten minutes later.

  /** The literal shell body of a named step in the `changes` job. */
  function stepScript(name: string): string {
    const start = CI_YML.indexOf(`- name: ${name}`);
    expect(start, `step "${name}" not found in ci.yml`).toBeGreaterThan(-1);
    const body = CI_YML.slice(start);
    const runAt = body.indexOf("run: |");
    const after = body.slice(runAt + "run: |".length);
    // The block scalar ends at the first line indented less than its contents.
    const lines = after.split("\n");
    const kept: string[] = [];
    for (const line of lines.slice(1)) {
      if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
      kept.push(line.startsWith(" ".repeat(10)) ? line.slice(10) : line);
    }
    return kept.join("\n");
  }

  it("a selection with NO groups is treated as EXTENDED, not as targeted", () => {
    // THE STATE, AND IT IS REACHABLE. This job is gated on
    // `browser_run || full_matrix_required`, so it can be reached with an EMPTY
    // selection — a diff touching only `vitest.config.ts` classifies as
    // full-matrix with no browser groups. An empty `browser_specs` makes the
    // command `npx playwright test --shard=N/M`, which runs THE WHOLE SUITE.
    //
    // Before this was fixed the whole suite ran under the TARGETED shard count
    // and the TARGETED ceiling, while the identical workload gets EXTENDED_SHARDS
    // shards and 35 min when it is named extended: fewer runners and less time
    // for strictly more work. Both shards would be cut at the cap and the
    // required check fails closed behind them.
    const script = stepScript("Select browser groups");
    const dir = makeTmpDir("hone-ci-step-");
    const outFile = path.join(dir, "github_output");
    try {
      writeFileSync(outFile, "");
      symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"));
      symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
      writeFileSync(path.join(dir, "changed.txt"), "vitest.config.ts\n");
      execFileSync("bash", ["-c", script], {
        cwd: dir,
        env: { ...localOnlyEnv(), GITHUB_OUTPUT: outFile },
        encoding: "utf8",
      });
      const emitted = readFileSync(outFile, "utf8");
      // Non-vacuity: this really is the empty-selection state.
      expect(emitted, "an empty selection means run everything").toMatch(
        /browser_specs=\s*$/m,
      );
      expect(emitted).toContain("browser_extended=true");
      expect(emitted).toContain(`browser_shards=${ALL_EXTENDED}`);
      expect(emitted).toContain(`browser_workers=${BROWSER_WORKERS}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits a well-formed matrix for a targeted diff", () => {
    const script = stepScript("Select browser groups");
    expect(script).toContain("browser_shards=");

    // RUNS IN A TEMP DIRECTORY, NOT THE REPOSITORY.
    //
    // The step reads `changed.txt` from its working directory, and an earlier
    // revision supplied that by writing the file into the repo root and deleting
    // it in a `finally`. A `finally` does not run when the worker is SIGKILLed —
    // a CI job timeout, a cancel, an OOM — and vitest runs files in PARALLEL, so
    // for the duration of this test an untracked `changed.txt` sat in a working
    // tree other tests and tools can observe. It is not in `.gitignore` either.
    //
    // A temp cwd with `scripts/` and `node_modules/` symlinked in gives the
    // script everything it resolves relative to cwd and touches nothing shared.
    // Node resolves symlinks, so `browser-groups.mjs` still loads its own
    // imports from the real `scripts/` directory.
    const dir = makeTmpDir("hone-ci-step-");
    const outFile = path.join(dir, "github_output");

    try {
      writeFileSync(outFile, "");
      symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"));
      symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
      writeFileSync(
        path.join(dir, "changed.txt"),
        "lib/booking/waitlist-invitation.ts\ncomponents/waitlist/invite-composer.tsx\n",
      );
      // Runs, or throws with the shell's own diagnostic.
      execFileSync("bash", ["-c", script], {
        cwd: dir,
        env: { ...localOnlyEnv(), GITHUB_OUTPUT: outFile },
        encoding: "utf8",
      });

      const emitted = readFileSync(outFile, "utf8");
      expect(emitted, "browser_run").toContain("browser_run=true");
      expect(emitted, "targeted, not extended").toContain("browser_extended=false");
      // THE MATRIX THIS CHANGE IS ABOUT, read from what the step actually
      // produced rather than from what the file says it would produce.
      // This diff selects well over 75 specs. It used to get a fourth shard;
      // at BROWSER_WORKERS workers it runs on the extended width, 3.
      expect(emitted).toContain("browser_shards=[1,2,3]");
      expect(emitted).toContain("browser_shard_total=3");
      expect(emitted).toContain(`browser_workers=${BROWSER_WORKERS}`);
      expect(emitted).toContain("browser_runner_vcpus=4");
      expect(emitted).toMatch(/browser_specs=e2e\/\S+/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // CI-COST-01. The empty-selection rule above emits browser_extended=true for
  // EVERY diff that selects no group, including docs-only and no-browser diffs
  // whose shards are skipped. The non-required storage-photos and webkit lanes
  // read browser_extended directly, so they ran on exactly those diffs. Their
  // extended term now needs browser_run. storage-photos ALSO runs on any database
  // change, because CI's db lane starts Supabase without storage-api.
  // This drives the REAL step output through the REAL job conditions.
  it("the non-required lanes do not run on a no-browser diff, and still run on extended and full-matrix ones", async () => {
    // @ts-expect-error - .mjs utility ships without type declarations
    const { classify } = await import("../../scripts/classify-changes.mjs");
    const script = stepScript("Select browser groups");
    const ifOf = (job: string) => {
      const block = CI_YML.slice(CI_YML.indexOf(`\n  ${job}:\n`));
      return block.match(/\n {4}if: (.*)\n/)![1];
    };
    // Evaluates exactly the expression shapes these two conditions use; anything
    // else is left unrewritten and refused, so the evaluator cannot silently pass.
    const evalIf = (expr: string, o: Record<string, string>, event = "push") => {
      const js = expr
        .replace(/^\$\{\{\s*|\s*\}\}$/g, "")
        // CI-COST-03: the validate gate, taken as passed (records-preflight.test.ts pins it).
        .replace("!cancelled() && needs.changes.result == 'success' && needs.records-preflight.result == 'success' && (github.event_name != 'pull_request' || needs.validate.result == 'success')", "true")
        .replace(/github\.event\.pull_request\.draft != true/g, "true")
        .replace(/github\.event_name != '(\w+)'/g, (_, v) => String(event !== v))
        .replace(/needs\.changes\.outputs\.(\w+) == '(\w+)'/g, (_, k, v) => String(o[k] === v))
        .replace(/contains\(needs\.changes\.outputs\.(\w+), '([^']+)'\)/g, (_, k, v) => String((o[k] ?? "").includes(v)));
      expect(js, "only booleans and operators remain").toMatch(/^[\s()|&!truefals]*$/);
      return Function(`return (${js})`)() as boolean;
    };
    const outputsFor = (files: string[]) => {
      const dir = makeTmpDir("hone-ci-step-");
      const outFile = path.join(dir, "github_output");
      try {
        writeFileSync(outFile, "");
        symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"));
        symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
        writeFileSync(path.join(dir, "changed.txt"), files.join("\n") + "\n");
        execFileSync("bash", ["-c", script], { cwd: dir, env: { ...localOnlyEnv(), GITHUB_OUTPUT: outFile }, encoding: "utf8" });
        const o: Record<string, string> = Object.fromEntries(
          readFileSync(outFile, "utf8").split("\n").filter(Boolean).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
        );
        const c = classify(files) as Record<string, unknown>;
        for (const k of ["full_matrix_required", "payment", "database", "storage_photos", "webkit_surface"]) o[k] = String(c[k]);
        return o;
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };
    // CI-COST-04: the extended term holds on a production push only.
    const SHARDS_EXTENDED = "(github.event_name != 'pull_request' && needs.changes.outputs.browser_run == 'true' && needs.changes.outputs.browser_extended == 'true')";
    const DATABASE = "needs.changes.outputs.storage_photos == 'true'";
    // [name, files, storage-photos runs, webkit runs]
    const cases: Array<[string, string[], boolean, boolean]> = [
      ["docs-only", ["docs/README.md"], false, false],
      ["migration-only (no storage reference, database lane only)", ["supabase/migrations/0391_retire_direct_public_lead_inserts.sql"], false, false],
      ["migration naming storage buckets (database lane, no browser)", ["supabase/migrations/0099_treatment_image_notes.sql"], true, false],
      ["a migration that cannot be read (deleted) fails safe to both lanes", ["supabase/migrations/0999_not_in_tree.sql"], true, true],
      ["extended via unattributed app code", ["app/(app)/dashboard/page.tsx"], true, true],
      ["full matrix", ["vitest.config.ts"], true, true],
    ];
    expect(ifOf("storage-photos"), "storage-photos starts on storage_photos, not on any database change").toContain(DATABASE);
    expect(ifOf("webkit-hon-62"), "webkit has no database term").not.toContain(DATABASE);
    for (const job of ["storage-photos", "webkit-hon-62"]) {
      const cond = ifOf(job);
      expect(cond, `${job} carries the guarded extended term`).toContain(SHARDS_EXTENDED);
      for (const [name, files, wantStorage, wantWebkit] of cases) {
        const want = job === "storage-photos" ? wantStorage : wantWebkit;
        const o = outputsFor(files);
        expect(evalIf(cond, o), `${job} on ${name}`).toBe(want);
        if (job === "storage-photos" && name.startsWith("migration-only")) {
          // The database term, not the extended term, is what keeps this run.
          expect(o.database, name).toBe("true");
          expect(o.browser_run, name).toBe("false");
          expect(evalIf(cond.replace(` || ${DATABASE}`, ""), o), `${job} without the database term on ${name}`).toBe(false);
        }
        if (!want) {
          // Non-vacuity: this diff really carries the empty-selection flag, and the
          // unguarded condition really would have started the job.
          expect(o.browser_run, name).toBe("false");
          expect(o.browser_extended, name).toBe("true");
          expect(evalIf(cond.replace(SHARDS_EXTENDED, "needs.changes.outputs.browser_extended == 'true'"), o), `${job} unguarded on ${name}`).toBe(true);
        }
      }
    }
    // CI-COST-04. The cases above are the production push. On a pull request the
    // extended term alone starts neither lane; every other reason still does.
    // null: not asserted. A spec's browser group may select the other lane's specs too.
    const prCases: Array<[string, string[], boolean | null, boolean | null]> = [
      ["docs-only", ["docs/README.md"], false, false],
      ["migration-only (no storage reference, database lane only)", ["supabase/migrations/0391_retire_direct_public_lead_inserts.sql"], false, false],
      ["extended via unattributed app code", ["app/(app)/clients/[id]/edit/page.tsx"], false, false],
      ["full matrix", ["vitest.config.ts"], true, true],
      ["a storage photo spec", ["e2e/fett-client-portrait.spec.ts"], true, null],
      ["a webkit spec", ["e2e/availability-hours-editor.spec.ts"], null, true],
      ["a payment spec", ["e2e-payment/quick-checkout-payment.spec.ts"], false, true],
    ];
    for (const job of ["storage-photos", "webkit-hon-62"]) {
      const cond = ifOf(job);
      for (const [name, files, wantStorage, wantWebkit] of prCases) {
        const want = job === "storage-photos" ? wantStorage : wantWebkit;
        if (want === null) continue;
        const o = outputsFor(files);
        expect(evalIf(cond, o, "pull_request"), `${job} on a PR: ${name}`).toBe(want);
        if (name.startsWith("extended via")) {
          // Non-vacuity: the shards really run extended here, and the same diff
          // still starts the lane on the production push.
          expect(o.browser_run, name).toBe("true");
          expect(o.browser_extended, name).toBe("true");
          expect(evalIf(cond, o, "push"), `${job} on the push: ${name}`).toBe(true);
        }
      }
    }
  }, 30_000); // drives the real emit step through several classifications: ~4 s alone, over the 5 s default under load
});

describe("the split covers the same specs, once and only once", () => {
  // Both passes, exactly as the e2e step runs them: pass A on every shard with
  // `--grep-invert @exclusive`, pass B once (shard 1) with `--grep @exclusive`.
  function checkSplit(specs: string[], total: number) {
    const all = listTests(specs);
    const parallel = shardArgs(total).map((s) => listTests(specs, s, ["--grep-invert", "@exclusive"]));
    const exclusive = listTests(specs, undefined, ["--grep", "@exclusive"]);

    // NON-VACUITY. A selection that listed nothing would satisfy every set
    // identity below and mean the opposite of what they claim.
    expect(all.length, "the unsharded run found no tests").toBeGreaterThan(100);
    for (const [i, sh] of parallel.entries()) {
      expect(sh.length, `shard ${i + 1} is empty`).toBeGreaterThan(0);
    }
    // `--list` prints no tags, so the tagged FILES stand in: the exclusive pass
    // lists only their tests, and (disjointness below) no parallel shard does.
    const files = exclusiveSpecs();
    const inExclusiveFile = (t: string) => files.some((f) => t.includes(`› ${f}:`));
    expect(exclusive.length, "the @exclusive pass found nothing").toBeGreaterThan(0);
    expect(exclusive.filter((t) => !inExclusiveFile(t)), "untagged tests in the @exclusive pass").toEqual([]);
    for (const [i, sh] of parallel.entries()) {
      expect(sh.filter((t) => exclusive.includes(t)), `shard ${i + 1} runs an @exclusive test in parallel`).toEqual([]);
    }
    // A tag may sit on ONE test: that test leaves the parallel pass and the rest of its file stays in it.
    const silence = all.find((t) => t.includes("redirect() and notFound() raise nothing that would be sent"));
    if (silence) {
      expect(exclusive, "the test-level @exclusive tag moved its test to the exclusive pass").toContain(silence);
      const file = silence.split(":")[0];
      expect(parallel.flat().some((t) => t.startsWith(file)), "the rest of a test-level tagged file stays parallel").toBe(true);
    }

    // EXHAUSTIVE: nothing dropped by the split.
    const runs = [...parallel, exclusive];
    expect(runs.flat().sort()).toEqual(all);

    // DISJOINT: nothing runs twice. Stated separately from the union because
    // a duplicated test and a dropped test cancel out in a length check.
    for (let i = 0; i < runs.length; i += 1) {
      for (let j = i + 1; j < runs.length; j += 1) {
        const overlap = runs[i].filter((t) => runs[j].includes(t));
        expect(overlap, `tests in BOTH run ${i + 1} and run ${j + 1}`).toEqual([]);
      }
    }

    // And the counts really do add up, which is the form a human checks.
    expect(runs.reduce((n, sh) => n + sh.length, 0)).toBe(all.length);
  }

  it(
    "targeted: union of the shards plus the @exclusive pass equals the unsharded run, with no overlap",
    { timeout: 180_000 },
    () => {
      const specs = targetedSpecs();
      expect(specs.length, "the worst-case targeted selection").toBeGreaterThan(30);
      // Non-vacuity for the exclusive pass: this selection carries DAT-002.
      expect(specs).toContain("e2e/dat-002-read-failure-refusal.spec.ts");
      checkSplit(specs, browserShardTotal({ extended: false, specCount: specs.length }));
    },
  );

  it(
    "extended: the whole suite over EXTENDED_SHARDS plus the @exclusive pass covers every test exactly once",
    { timeout: 240_000 },
    () => {
      checkSplit([], EXTENDED_SHARDS);
    },
  );
});

/** Spec files carrying the `@exclusive` tag (stack-global state; run alone). */
function exclusiveSpecs(): string[] {
  return readdirSync(path.join(ROOT, "e2e"))
    .filter((f) => f.endsWith(".spec.ts"))
    .filter((f) => /tag:\s*\[?[^\]\n]*"@exclusive"/.test(readFileSync(path.join(ROOT, "e2e", f), "utf8")));
}


describe("native-only case-level sharding preserves both 3G models", () => {
  it("all24 native cases are disjoint and exhaustive across the EXTENDED_SHARDS runners", { timeout: 120_000 }, () => {
    const specs = ["e2e/machine-create-mode-journey.spec.ts"];
    const args = ["--grep=native 3G (durability|text durability|uncommitted recovery)", "--fully-parallel", "--workers=1"];
    const all = listTests(specs, undefined, args);
    const shards = shardArgs(EXTENDED_SHARDS).map((shard) => listTests(specs, shard, args));
    expect(all).toHaveLength(24);
    expect(all.some((name) => name.includes("Senior 3G"))).toBe(true);
    expect(all.some((name) => name.includes("Junior 3G"))).toBe(true);
    const desktopReload = all.filter((name) => name.includes("native 3G text durability desktop initial reload"));
    expect(desktopReload).toHaveLength(2);
    expect(desktopReload.filter((name) => name.includes("Senior 3G") && name.includes(" / blend:"))).toHaveLength(1);
    expect(desktopReload.filter((name) => name.includes("Junior 3G") && name.includes(" / blend:"))).toHaveLength(1);
    expect(shards.map((shard) => shard.length)).toEqual(Array.from({ length: EXTENDED_SHARDS }, () => 24 / EXTENDED_SHARDS));
    expect(shards.flat().sort()).toEqual(all);
    expect(new Set(shards.flat()).size).toBe(all.length);
  });
});
