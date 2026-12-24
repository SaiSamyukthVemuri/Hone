import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const up = readFileSync("supabase/migrations/0481_paid_signup_expired_operator_invitations.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0481_paid_signup_expired_operator_invitations.down.sql", "utf8");

describe("0481 expired operator invitations", () => {
  it("guards the 0447 column and the exact functions before replacing or restoring them", () => {
    expect(up).toContain("and atttypid = 'pg_catalog.timestamptz'::regtype and attnotnull");
    const predecessor = ["7b987190f47a9965d35c6f6816fb2970", "db07c17f3ffcf30d1163b885e6059dca", "5af28c541018d60a4f12b5e23c30ff7b",
      "25e8a61b71c0822889e0fcf09223d9dd", "10d674b280ba7f26aea0510e049717e2", "9a2d4dd0304e651947cce50f6d850193",
      "697dff5e214dfb51207a92a427c69332", "b1f5c7b616ca2db259a99254b4ce02a8"];
    const replacement = ["8c0cae77994b96099166622617c024f0", "0e37c75e2b1afcaac58381197db26bf8", "20b6e6242d85404460a096316a40f249",
      "154c4725fe624b5a8f360d10b7ec4673", "79f52b135ede013df95d601767f72a48", "6c979a43cf0571b1c6ffc99141fc6b06",
      "246bc2fedbc87b4b0168b145c17d843e", "50eef8d866024378dd4fe1aa7e21a4fc"];
    for (const [file, guards, readback] of [[up, predecessor, replacement], [down, replacement, predecessor]] as const) {
      const firstDefinition = file.indexOf("create or replace function");
      const lastDefinition = file.lastIndexOf("create or replace function");
      for (const digest of guards) {
        expect(file.indexOf(digest)).toBeGreaterThan(file.indexOf("begin;"));
        expect(file.indexOf(digest)).toBeLessThan(firstDefinition);
      }
      for (const digest of readback) {
        expect(file.indexOf(digest)).toBeGreaterThan(lastDefinition);
        expect(file.indexOf(digest)).toBeLessThan(file.lastIndexOf("commit;"));
      }
      expect(file).not.toMatch(/\b(?:grant|revoke)\s+(?:all|execute)\b/i);
    }
  });

  it("counts only unexpired invitations in every seat count it redefines", () => {
    for (const name of ["hone_team_seat_counts", "hone_paid_attempt_blocker", "front_desk_seat_claim", "admin_list_front_desk", "owner_front_desk_summary"]) {
      const start = up.indexOf(`create or replace function public.${name}(`);
      expect(start, name).toBeGreaterThan(-1);
      const body = up.slice(start, up.indexOf("$$;", up.indexOf("$$", start) + 2));
      expect(body, name).toMatch(/\.status ?= ?'pending'[\s\S]*\.expires_at > now\(\)/);
    }
  });
});
