import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
// @ts-expect-error - .mjs utilities ship without type declarations
import { specsForGroups, browserShardTotal, TARGETED_SPECS_PER_SHARD, BROWSER_GROUPS } from "../../scripts/browser-groups.mjs";

const ROOT = path.resolve(__dirname, "../..");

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
  it("the matrix and the --shard divisor come from ONE derived value", () => {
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
    const targetedCmd = CI_YML.slice(CI_YML.indexOf("npx playwright test ${{ needs.changes.outputs.browser_specs }}"));
    const targetedLine = targetedCmd.slice(0, targetedCmd.indexOf("\n"));
    expect(targetedLine, "the targeted divisor is not the derived total").toContain(
      "--shard=${{ matrix.shard }}/${SHARD_TOTAL}",
    );
    expect(targetedLine, "the targeted divisor is a literal again").not.toMatch(/\/\d+\s*$/);
  });

  it("the targeted lane NEVER launches more shards than it has spec files", () => {
    expect(CI_YML).toContain(
      "const shardTotal = m.browserShardTotal({ extended, specCount: specs ? specs.length : 0 });",
    );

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

  it("a large targeted selection gets a fourth shard, never more than extended's four", () => {
    const shards = (specCount: number) => browserShardTotal({ extended: false, specCount });
    expect(shards(111)).toBe(4);
    expect(shards(97)).toBe(4);
    expect(shards(76)).toBe(4);
    for (const files of [3, 28, 52, 55, 75]) expect(shards(files)).toBe(3);
    for (let files = 1; files <= 400; files++) {
      expect(shards(files), `${files} specs`).toBeLessThanOrEqual(
        browserShardTotal({ extended: true, specCount: files }),
      );
      if (files <= 4 * TARGETED_SPECS_PER_SHARD) {
        expect(
          files / shards(files),
          `${files} specs put more than ${TARGETED_SPECS_PER_SHARD} on a shard`,
        ).toBeLessThanOrEqual(TARGETED_SPECS_PER_SHARD);
      }
    }
  });

  it("the extended lane still runs exactly four, untouched", () => {
    for (const specCount of [0, 1, 111, 500]) {
      expect(browserShardTotal({ extended: true, specCount })).toBe(4);
    }
    expect(CI_YML).toMatch(/--shard=\$\{\{ matrix\.shard \}\}\/4/);
    expect(specsForGroups(Object.keys(BROWSER_GROUPS)).length).toBeGreaterThanOrEqual(4);
  });

  it("measured cold setup and augmented native ceilings keep targeted coverage unchanged", () => {
    expect(CI_YML).toContain(
      "timeout-minutes: ${{ (needs.changes.outputs.browser_extended == 'true' || contains(needs.changes.outputs.browser_specs, 'machine-create-mode-journey.spec.ts')) && 35 || 19 }}",
    );
    expect(CI_YML).toContain("run39713000378");
    expect(CI_YML).toContain("mobile:3 observed passes");
    expect(CI_YML).toContain("target <10 min per shard");
  });
});

describe("the step that emits the matrix actually RUNS", () => {

  function stepScript(name: string): string {
    const start = CI_YML.indexOf(`- name: ${name}`);
    expect(start, `step "${name}" not found in ci.yml`).toBeGreaterThan(-1);
    const body = CI_YML.slice(start);
    const runAt = body.indexOf("run: |");
    const after = body.slice(runAt + "run: |".length);
    const lines = after.split("\n");
    const kept: string[] = [];
    for (const line of lines.slice(1)) {
      if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
      kept.push(line.startsWith(" ".repeat(10)) ? line.slice(10) : line);
    }
    return kept.join("\n");
  }

  it("a selection with NO groups is treated as EXTENDED, not as targeted", () => {
    const script = stepScript("Select browser groups");
    const dir = mkdtempSync(path.join(tmpdir(), "hone-ci-step-"));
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
      expect(emitted, "an empty selection means run everything").toMatch(
        /browser_specs=\s*$/m,
      );
      expect(emitted).toContain("browser_extended=true");
      expect(emitted).toContain("browser_shards=[1,2,3,4]");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("emits a well-formed matrix for a targeted diff", () => {
    const script = stepScript("Select browser groups");
    expect(script).toContain("browser_shards=");

    const dir = mkdtempSync(path.join(tmpdir(), "hone-ci-step-"));
    const outFile = path.join(dir, "github_output");

    try {
      writeFileSync(outFile, "");
      symlinkSync(path.join(ROOT, "scripts"), path.join(dir, "scripts"));
      symlinkSync(path.join(ROOT, "node_modules"), path.join(dir, "node_modules"));
      writeFileSync(
        path.join(dir, "changed.txt"),
        "lib/booking/waitlist-invitation.ts\ncomponents/waitlist/invite-composer.tsx\n",
      );
      execFileSync("bash", ["-c", script], {
        cwd: dir,
        env: { ...localOnlyEnv(), GITHUB_OUTPUT: outFile },
        encoding: "utf8",
      });

      const emitted = readFileSync(outFile, "utf8");
      expect(emitted, "browser_run").toContain("browser_run=true");
      expect(emitted, "targeted, not extended").toContain("browser_extended=false");
      expect(emitted).toContain("browser_shards=[1,2,3,4]");
      expect(emitted).toContain("browser_shard_total=4");
      expect(emitted).toMatch(/browser_specs=e2e\/\S+/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("the non-required lanes do not run on a no-browser diff, and still run on extended and full-matrix ones", async () => {
    // @ts-expect-error - .mjs utility ships without type declarations
    const { classify } = await import("../../scripts/classify-changes.mjs");
    const script = stepScript("Select browser groups");
    const ifOf = (job: string) => {
      const block = CI_YML.slice(CI_YML.indexOf(`\n  ${job}:\n`));
      return block.match(/\n {4}if: (.*)\n/)![1];
    };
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
      const dir = mkdtempSync(path.join(tmpdir(), "hone-ci-step-"));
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
    const SHARDS_EXTENDED = "(github.event_name != 'pull_request' && needs.changes.outputs.browser_run == 'true' && needs.changes.outputs.browser_extended == 'true')";
    const DATABASE = "needs.changes.outputs.storage_photos == 'true'";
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
          expect(o.database, name).toBe("true");
          expect(o.browser_run, name).toBe("false");
          expect(evalIf(cond.replace(` || ${DATABASE}`, ""), o), `${job} without the database term on ${name}`).toBe(false);
        }
        if (!want) {
          expect(o.browser_run, name).toBe("false");
          expect(o.browser_extended, name).toBe("true");
          expect(evalIf(cond.replace(SHARDS_EXTENDED, "needs.changes.outputs.browser_extended == 'true'"), o), `${job} unguarded on ${name}`).toBe(true);
        }
      }
    }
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
          expect(o.browser_run, name).toBe("true");
          expect(o.browser_extended, name).toBe("true");
          expect(evalIf(cond, o, "push"), `${job} on the push: ${name}`).toBe(true);
        }
      }
    }
  }, 30_000);
});

describe("the split covers the same specs, once and only once", () => {
  it(
    "union of the shards equals the unsharded run, with no overlap",
    { timeout: 120_000 },
    () => {
      const specs = targetedSpecs();
      expect(specs.length, "the worst-case targeted selection").toBeGreaterThan(30);

      const all = listTests(specs);
      const shards = ["1/3", "2/3", "3/3"].map((s) => listTests(specs, s));

      expect(all.length, "the unsharded run found no tests").toBeGreaterThan(100);
      for (const [i, sh] of shards.entries()) {
        expect(sh.length, `shard ${i + 1} is empty`).toBeGreaterThan(0);
      }

      expect(shards.flat().sort()).toEqual(all);

      for (let i = 0; i < shards.length; i += 1) {
        for (let j = i + 1; j < shards.length; j += 1) {
          const overlap = shards[i].filter((t) => shards[j].includes(t));
          expect(overlap, `tests in BOTH shard ${i + 1} and shard ${j + 1}`).toEqual([]);
        }
      }

      expect(shards.reduce((n, sh) => n + sh.length, 0)).toBe(all.length);
    },
  );
});

describe("native-only case-level sharding preserves both 3G models", () => {
  it("all24 native cases are disjoint and exhaustive across the four existing runners", { timeout: 120_000 }, () => {
    const specs = ["e2e/machine-create-mode-journey.spec.ts"];
    const args = ["--grep=native 3G (durability|text durability|uncommitted recovery)", "--fully-parallel", "--workers=1"];
    const all = listTests(specs, undefined, args);
    const shards = ["1/4", "2/4", "3/4", "4/4"].map((shard) => listTests(specs, shard, args));
    expect(all).toHaveLength(24);
    expect(all.some((name) => name.includes("Senior 3G"))).toBe(true);
    expect(all.some((name) => name.includes("Junior 3G"))).toBe(true);
    const desktopReload = all.filter((name) => name.includes("native 3G text durability desktop initial reload"));
    expect(desktopReload).toHaveLength(2);
    expect(desktopReload.filter((name) => name.includes("Senior 3G") && name.includes(" / blend:"))).toHaveLength(1);
    expect(desktopReload.filter((name) => name.includes("Junior 3G") && name.includes(" / blend:"))).toHaveLength(1);
    expect(shards.map((shard) => shard.length)).toEqual([6, 6, 6, 6]);
    expect(shards.flat().sort()).toEqual(all);
    expect(new Set(shards.flat()).size).toBe(all.length);
  });
});
