import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(__dirname, "..", "..");

describe("chain census — no unconstrained actor LIMIT 1 survives", () => {
  const SUPERSEDED: Record<string, string> = {
    "0168_treatment_image_write_commands.sql": "0178",
    "0167_session_write_commands.sql": "0181",
  };

  it("finds no unconstrained resolver outside the superseded allow-list", () => {
    const dir = join(ROOT, "supabase/migrations");
    const offenders: string[] = [];
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
      const text = readFileSync(join(dir, f), "utf8")
        .split("\n")
        .map((l) => l.replace(/--.*$/, ""))
        .join("\n");
      for (const m of text.matchAll(
        /from\s+public\.practitioners[\s\S]{0,220}?limit\s+1/gi,
      )) {
        const blk = m[0];
        if (!/auth\.uid\(\)|p_actor_user_id|v_uid/.test(blk)) continue;
        if (/studio_id\s*=/i.test(blk)) continue;
        if (/count\s*\(/i.test(blk)) continue;
        if (f in SUPERSEDED) continue;
        offenders.push(`${f}: ${blk.replace(/\s+/g, " ").slice(0, 120)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
