import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(`supabase/${file}`, "utf8");
const predecessor = read("migrations/0173_appointment_repair_commands.sql");
const forward = read("migrations/0494_appointment_notes_compare_and_set.sql");
const rollback = read("rollbacks/0494_appointment_notes_compare_and_set.down.sql");
const digest = (body: string) => createHash("md5").update(body).digest("hex");
const legacyBody = predecessor.match(/create or replace function public\.set_appointment_notes\([\s\S]*?\nas \$\$([\s\S]*?)\$\$;/)?.[1];
const compareBody = forward.match(/create function public\.set_appointment_notes_if_current\([\s\S]*?\nas \$\$([\s\S]*?)\$\$;/)?.[1];

describe("0494 sealed SQL and deployment transition", () => {
  it("requires migration first and leaves the exact 0173 service-only command intact", () => {
    expect(legacyBody).toBeDefined();
    const fingerprint = digest(legacyBody!);
    expect(forward).toMatch(/^-- ORDER: apply this BEFORE the application change ships$/m);
    for (const sql of [forward, rollback]) {
      expect(sql).toMatch(/^begin;$/m);
      expect(sql).toMatch(/^set local lock_timeout = '5s';$/m);
      expect(sql).toMatch(/^commit;$/m);
      expect(sql).toContain(fingerprint);
      expect(sql).not.toMatch(/(?:create|drop) (?:or replace )?function public\.set_appointment_notes\(/i);
    }
    expect(compareBody).toBeDefined();
    expect(rollback).toContain(digest(compareBody!));
    expect(rollback).toContain("drop function public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text);");
  });

  it("has a mandatory exact expectation, keeps source notes private, and locks before comparison and write", () => {
    expect(forward).toMatch(/p_expected_notes text\n\)/);
    expect(forward).toContain("revoke all on function public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text) from public, anon, authenticated;");
    expect(forward).toContain("grant execute on function public.set_appointment_notes_if_current(uuid,uuid,uuid,text,text) to service_role;");
    const body = compareBody!;
    const points = ["appointment_actor_role(", "lock_appointment_for_command(", "return 'appointment_not_found'", "v_appt.notes is distinct from p_expected_notes", "return 'notes_changed'", "return public.set_appointment_notes("];
    const offsets = points.map((point) => body.indexOf(point));
    expect(offsets.every((pos, index) => pos >= 0 && (index === 0 || pos > offsets[index - 1]))).toBe(true);
    expect(body).not.toMatch(/return v_appt\.notes|coalesce\(p_expected_notes/i);
  });
});
