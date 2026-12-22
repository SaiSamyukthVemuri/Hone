import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { closeSync, openSync, cpSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { makeTmpDir } from "@/tests/helpers/tmp-dir";
const ROOT = path.resolve(__dirname, "../..");
const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function copyRoot(): string {
  const dir = realpathSync(makeTmpDir("hone-schema-cli-"));
  scratch.push(dir);
  mkdirSync(path.join(dir, "scripts"));
  cpSync(path.join(ROOT, "scripts/schema-snapshot.mjs"), path.join(dir, "scripts/schema-snapshot.mjs"));
  cpSync(path.join(ROOT, "supabase/migrations"), path.join(dir, "supabase/migrations"), { recursive: true });
  cpSync(path.join(ROOT, "supabase/schema-snapshot.json"), path.join(dir, "supabase/schema-snapshot.json"));
  return dir;
}
function cli(dir: string, ...args: string[]) {
  const stderr = path.join(dir, "snapshot.stderr");
  const fd = openSync(stderr, "w", 0o600);
  try {
    const result = spawnSync(process.execPath, [path.join(dir, "scripts/schema-snapshot.mjs"), ...args], {
      stdio: ["ignore", "ignore", fd], timeout: 30_000,
    });
    if (result.error) throw result.error;
    return { status: result.status, stderr: readFileSync(stderr, "utf8") };
  } finally {
    closeSync(fd);
  }
}
describe("schema snapshot: the command every migration PR runs", () => {
  it("check mode passes on the committed snapshot, fails actionably on a new migration, and --write repairs it", () => {
    const dir = copyRoot();
    expect(cli(dir).status).toBe(0);
    writeFileSync(path.join(dir, "supabase/migrations/9999_zz_new.sql"), "begin;\ncreate table public.zz_new (id uuid);\ncommit;\n");
    const stale = cli(dir);
    expect(stale.status).toBe(1);
    expect(stale.stderr).toContain("supabase/schema-snapshot.json is stale against supabase/migrations: run npm run schema:snapshot -- --write");
    expect(cli(dir, "--write").status).toBe(0);
    expect(cli(dir).status).toBe(0);
    expect(JSON.parse(readFileSync(path.join(dir, "supabase/schema-snapshot.json"), "utf8")).public.tables).toContain("zz_new");
  });
  it("is wired: the npm script exists and verify:prepush runs the check", () => {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
    expect(pkg.scripts["schema:snapshot"]).toBe("node scripts/schema-snapshot.mjs");
    const prepush = readFileSync(path.join(ROOT, "scripts/verify-prepush.mjs"), "utf8");
    expect(prepush).toMatch(/check\("schema snapshot matches supabase\/migrations"[\s\S]*?execFileSync\("node", \["scripts\/schema-snapshot\.mjs"\]/);
  });
});
