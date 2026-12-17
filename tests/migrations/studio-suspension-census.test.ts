import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stripComments } from "./helpers/function-census";

// HON-83 / 0554. Source tripwire beside the DB sweep (tests/db/studio-suspension-callable-surface.db.test.ts, the proof).
// A security-definer command a signed-in person can call that resolves membership by reading practitioners or
// studio_receptionists with auth.uid() itself, instead of through a helper 0554 makes refuse a suspended studio, would
// keep serving a suspended studio. Its LATEST definition must ask the suspension question itself. A command added after
// 0554 is held to the same rule.

const DIR = "supabase/migrations";
const RESOLVERS = [
  "is_studio_member",
  "is_studio_owner",
  "session_actor_practitioner",
  "own_practitioner_in_studio",
  "receptionist_actor_id",
  "assert_session_studio_for_actor",
  "assert_session_writable",
  "audit_actor_is_caller",
  "client_id_photo_actor",
  "treatment_image_actor",
  "member_owns_scoped_timed_block",
];
const GUARD = /public\.(assert_studio_not_suspended|studio_is_suspended)\(|suspended_at is not null/;

// Self-scoped, not studio-scoped: the caller's own rows across studios, no studio data served.
const NOT_STUDIO_SCOPED = new Set(["my_suspended_studios"]);

type Def = { name: string; file: string; header: string; body: string };

function latestDefinitions(): { defs: Map<string, Def>; all: string } {
  const files = readdirSync(DIR).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
  const defs = new Map<string, Def>();
  let all = "";
  for (const file of files) {
    const sql = stripComments(readFileSync(`${DIR}/${file}`, "utf8"));
    all += sql + "\n";
    const re = /create\s+(?:or\s+replace\s+)?function\s+public\.([a-z0-9_]+)\s*\(([\s\S]*?)\)\s*returns([\s\S]*?)\$(\w*)\$([\s\S]*?)\$\4\$/gi;
    for (let m = re.exec(sql); m; m = re.exec(sql)) {
      defs.set(m[1], { name: m[1], file, header: m[3], body: m[5] });
    }
  }
  return { defs, all };
}

function callableBySignedIn(name: string, all: string): boolean {
  return new RegExp(`grant\\s+execute\\s+on\\s+function\\s+public\\.${name}\\s*\\([^)]*\\)\\s+to\\s+[a-z_,\\s]*\\b(authenticated|anon)\\b`, "i").test(all);
}

function unguarded(): string[] {
  const { defs, all } = latestDefinitions();
  const out: string[] = [];
  for (const d of defs.values()) {
    if (NOT_STUDIO_SCOPED.has(d.name)) continue;
    if (!/security\s+definer/i.test(d.header)) continue;
    if (!callableBySignedIn(d.name, all)) continue;
    if (!/auth\.uid\(\)/.test(d.body)) continue;
    if (!/public\.(practitioners|studio_receptionists)\b/.test(d.body)) continue;
    if (RESOLVERS.some((r) => new RegExp(`public\\.${r}\\(`).test(d.body))) continue;
    if (GUARD.test(d.body)) continue;
    out.push(`${d.name} (${d.file})`);
  }
  return out.sort();
}

describe("0554 suspension census", () => {
  it("every signed-in definer command that resolves membership itself refuses a suspended studio", () => {
    expect(unguarded()).toEqual([]);
  });

  it("the census sees the machine switch commands of 0435 (non-vacuity)", () => {
    const { defs, all } = latestDefinitions();
    for (const n of ["get_studio_machine_choices", "set_studio_machine_default", "set_studio_machine_model"]) {
      const d = defs.get(n);
      expect(d, n).toBeDefined();
      expect(/security\s+definer/i.test(d!.header), n).toBe(true);
      expect(callableBySignedIn(n, all), n).toBe(true);
    }
  });
});
