import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { KAPPA_BASE, verifyKappaTarget } from "../helpers/kappa-targets";

const script = "tests/helpers/kappa-hosted.mjs";
const source = readFileSync(script, "utf8");

describe("the disposable review database", () => {
  it("checks the entire migration catalogue before the Kappa change and the exact published addition afterwards", () => {
    const catalog = JSON.parse(readFileSync("tests/fixtures/kappa-review-catalog.json", "utf8"));
    const baseline = readFileSync("supabase/schema-snapshot.json");
    const overlay = execFileSync("git", ["show", KAPPA_BASE + ":kappa-only/catch-up/0427_0428_catch_up.sql"], { encoding: "utf8" });
    const body = overlay.match(/create or replace function public\.sms_carry_shared_stops_to_approved_senders\(\)[\s\S]*?\nas \$\$([\s\S]*?)\$\$;/)?.[1];
    if (!body) throw new Error("Missing published helper");
    expect(catalog.added).toEqual(["sms_carry_shared_stops_to_approved_senders"]);
    expect(JSON.parse(baseline.toString()).public.functions).not.toContain(catalog.added[0]);
    expect(catalog.migrationsSha256).toBe(createHash("sha256").update(baseline).digest("hex"));
    expect(catalog.bodySha256).toBe(createHash("sha256").update(body).digest("hex"));
    const steps = source.indexOf("for (const sql of steps) await client.query(sql);");
    expect(source.indexOf("await verifyCatalog([]);")).toBeGreaterThan(-1);
    expect(source.indexOf("await verifyCatalog([]);")).toBeLessThan(steps);
    expect(source.indexOf("await verifyCatalog(catalog.added);")).toBeGreaterThan(steps);
    expect(source).toContain("assert.deepEqual(await functions(), [...baseline, ...added].sort());");
    expect(source).toContain("assert.equal(sha256(row.prosrc), catalog.bodySha256);");
  });
  it("proves the chain already includes the first repair and installs only the two remaining published steps in order", () => {
    verifyKappaTarget();
    const rows = [...source.matchAll(/\["([\d_a-z]+\.sql)", "([\da-f]{64})"\]/g)];
    const historical = "0411_catch_up.sql";
    const baseline = "supabase/migrations/0411_retire_multiplex_legacy_area.sql";
    const published = execFileSync("git", ["show", KAPPA_BASE + ":kappa-only/catch-up/" + historical]);
    expect(createHash("sha256").update(published).digest("hex")).toBe("ede429c7adf0f3b6e8163ff25ae86f6fbf0a1a84db454c70824ab4877bfff58b");
    const checkedIn = readFileSync(baseline, "utf8");
    const pin = createHash("sha256").update(checkedIn).digest("hex");
    expect(source).toContain(`assert.equal(sha256(readFileSync("${baseline}")), "${pin}")`);
    const definition = /create or replace function public\.retire_multiplex_legacy_area\([\s\S]+?\n\$\$;/;
    const predecessor = published.toString().match(definition)?.[0];
    expect(predecessor).toBeDefined();
    expect(checkedIn.match(definition)?.[0]).toBe(predecessor);
    expect(source).not.toContain(historical);
    expect(rows.map((m) => m[1])).toEqual(["0411_labelled_area.sql", "0427_0428_catch_up.sql"]);
    for (const [, file, digest] of rows) {
      const content = execFileSync("git", ["show", KAPPA_BASE + ":kappa-only/catch-up/" + file]);
      expect(createHash("sha256").update(content).digest("hex")).toBe(digest);
    }
    expect(source).toContain('host: "127.0.0.1", port: 54322');
    expect(source.match(/assert.deepEqual\(await history\(\), versions\);/g)).toHaveLength(2);
  });
  it("cannot run in a local shell, on production or with a connection override", () => {
    const base = { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", GITHUB_REPOSITORY: "SaiSamyukthVemuri/Hone", GITHUB_EVENT_NAME: "workflow_dispatch" };
    for (const env of [{}, { ...base, GITHUB_REF: "refs/heads/main" }, { ...base, GITHUB_REF: "refs/heads/ops/kappa-verify-chart-1229", PGPORT: "1" }]) {
      const attempt = spawnSync(process.execPath, [script], { env: { NODE_ENV: "test", ...env }, encoding: "utf8" });
      expect(attempt.status).toBe(1);
      expect(attempt.stderr).toContain("AssertionError");
      expect(attempt.stderr).not.toMatch(/ECONN|pg-pool/i);
    }
  });
});
