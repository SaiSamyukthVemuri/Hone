import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { expect } from "vitest";

export const ROOT = path.resolve(__dirname, "../..");
const playwright = require.resolve("@playwright/test/cli");
export const shardArgs = (total: number) => Array.from({ length: total }, (_, i) => `${i + 1}/${total}`);

/**
 * An environment Playwright's config will agree to load.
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
export function localOnlyEnv(): NodeJS.ProcessEnv {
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
export function listTests(specs: string[], shard?: string, extraArgs: string[] = []): string[] {
  const args = [playwright, "test", ...specs, "--list", "--reporter=list"];
  if (shard) args.push(`--shard=${shard}`);
  args.push(...extraArgs);
  const out = execFileSync(process.execPath, args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    env: {
      ...localOnlyEnv(),
      // Reuse compiled JS across CLI starts. Playwright still discovers every test on each call.
      NODE_COMPILE_CACHE: path.join(ROOT, "node_modules/.cache/playwright-list-bytecode"),
    },
  });
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.startsWith("[") && l.includes("›"))
    .sort();
}

/** Spec files carrying the `@exclusive` tag (stack-global state; run alone). */
export function exclusiveSpecs(): string[] {
  return readdirSync(path.join(ROOT, "e2e"))
    .filter((f) => f.endsWith(".spec.ts"))
    .filter((f) => /tag:\s*\[?[^\]\n]*"@exclusive"/.test(readFileSync(path.join(ROOT, "e2e", f), "utf8")));
}

// Both passes, exactly as the e2e step runs them: pass A on every shard with
// `--grep-invert @exclusive`, pass B once (shard 1) with `--grep @exclusive`.
export function checkSplit(specs: string[], total: number) {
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
