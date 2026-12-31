import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { normalizeSql } from "./helpers/grant-posture";
import { fileForVersion, isRepoMax } from "./helpers/migration-state";

// 0741 and 0742: source contract. Behaviour is proved in tests/db/studio-payment-country-owner-0500.db.test.ts,
// tests/db/studio-agreement-rules-0600.db.test.ts and tests/db/chart-review-corrections-0741-0742.db.test.ts.
const raw = (path: string) => readFileSync(path, "utf8");
const md5 = (text: string) => createHash("md5").update(text).digest("hex");
const code = (sql: string) => normalizeSql(sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n"));
const texts = (sql: string) => ({ from: sql.match(/\$old\$([\s\S]*?)\$old\$/)![1]!, to: sql.match(/\$new\$([\s\S]*?)\$new\$/)![1]! });
const pins = (sql: string) => [...sql.matchAll(/is distinct from '([0-9a-f]{32})'/g)].map((m) => m[1]!);
const files = (version: string) => {
  const up = fileForVersion(version);
  return { up: raw(`supabase/migrations/${up}`), down: raw(`supabase/rollbacks/${up.replace(/\.sql$/, ".down.sql")}`) };
};

describe.each(["0741", "0742"])("%s", (version) => {
  const { up, down } = files(version);

  it("runs in its own transaction with a lock timeout and only replaces one function body", () => {
    for (const sql of [up, down]) {
      expect(code(sql).trim()).toMatch(/^begin;\s*set local lock_timeout = '5s';[\s\S]*commit;$/);
      expect(code(sql)).not.toMatch(/\b(grant|revoke|alter|drop|insert into|update public|delete from)\b/);
      expect(sql.match(/\bexecute\b/g)).toHaveLength(1);
      expect(sql).toContain("to_jsonb(v_after) - 'prosrc' is distinct from to_jsonb(v_before) - 'prosrc'");
    }
  });

  it("the way back exchanges the same two texts and the same two pins", () => {
    expect(texts(down)).toEqual({ from: texts(up).to, to: texts(up).from });
    expect(pins(up)).toHaveLength(2);
    expect(pins(down)).toEqual([...pins(up)].reverse());
  });
});

it("0741 pins the text of 0500 and the text it becomes", () => {
  const { up } = files("0741");
  const body = raw(`supabase/migrations/${fileForVersion("0500")}`).split("create function public.studio_payment_trace(")[1]!.split("$$")[1]!;
  const { from, to } = texts(up);
  expect(body.split(from)).toHaveLength(2);
  expect(pins(up)).toEqual([md5(body), md5(body.replace(from, to))]);
});

it("0742 is the newest migration", () => {
  expect(isRepoMax("0742")).toBe(true);
});
