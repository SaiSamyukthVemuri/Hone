import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isRepoMax } from "./helpers/migration-state";

const up = readFileSync("supabase/migrations/0490_treatment_photo_details.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0490_treatment_photo_details.down.sql", "utf8");

describe("photo details migration", () => {
  it("is allocated at the top and applies before code that reads the new columns", () => {
    expect(isRepoMax("0490")).toBe(true);
    expect(up).toContain("-- ORDER: apply this BEFORE the application change ships");
  });

  it("uses existing storage and actor authority without editing attachment or consent state", () => {
    expect(up).toContain("public.treatment_image_actor(v_studio)");
    expect(up).toContain("public.create_treatment_image_metadata(p_id, p_client_id, p_session_id, p_session_block_id");
    expect(up).toContain("s.record_status is distinct from 'finalized' and s.record_status is distinct from 'void'");
    expect(up).not.toMatch(/set (?:session_id|session_block_id|storage_\w+)|photo_consent/);
    expect(up.match(/from public, anon, authenticated, service_role;/g)).toHaveLength(2);
    expect(up.match(/^grant .* to authenticated;$/gm)).toHaveLength(2);
  });

  it("refuses to roll back the schema once doing so would lose stored details", () => {
    expect(down.indexOf("lock table public.treatment_images")).toBeLessThan(down.indexOf("if exists"));
    expect(down.indexOf("raise exception '0490 rollback")).toBeLessThan(down.indexOf("drop column photo_title"));
  });
});
