import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const up = readFileSync("supabase/migrations/0490_treatment_photo_details.sql", "utf8");
const down = readFileSync("supabase/rollbacks/0490_treatment_photo_details.down.sql", "utf8");

describe("photo details migration", () => {
  it("applies before code that reads the new columns", () => {
    expect(up).toContain("-- ORDER: apply this BEFORE the application change ships");
  });

  it("uses existing storage and actor authority without editing attachment or consent state", () => {
    expect(up).toContain("public.treatment_image_actor(t.studio_id)");
    expect(up).toContain("public.create_treatment_image_metadata(p_id, p_client_id, p_session_id, p_session_block_id");
    expect(up).toContain("s.record_status is distinct from 'finalized' and s.record_status is distinct from 'void'");
    expect(up).not.toMatch(/set (?:session_id|session_block_id|storage_\w+)|photo_consent/);
    expect(up.match(/from public, anon, authenticated, service_role;/g)).toHaveLength(3);
    expect(up.match(/^grant .* to authenticated;$/gm)).toHaveLength(3);
  });

  it("stores archived photo edits in the private gallery relation before the live-photo update", () => {
    expect(up).toMatch(/if v_record_status in \('finalized', 'void'\) then\s*insert into public\.treatment_photo_gallery_details[\s\S]*?return p_image_id;\s*end if;\s*update public\.treatment_images/);
    expect(up).toContain("grant select on public.treatment_photo_gallery_details to authenticated;");
    expect(up).toContain("and public.is_studio_member(t.studio_id)");
    expect(up).not.toMatch(/grant (?:insert|update|delete).*treatment_photo_gallery_details/);
  });

  it("refuses a stale edit under the row lock, before either write, with the shared stale-save code", () => {
    const body = up.slice(up.indexOf("create function public.set_treatment_image_details("));
    const at = (text: string) => { expect(body).toContain(text); return body.indexOf(text); };
    expect(at("for update of t;")).toBeLessThan(at("using errcode = 'HN409'"));
    expect(at("using errcode = 'HN409'")).toBeLessThan(at("insert into public.treatment_photo_gallery_details"));
    expect(at("using errcode = 'HN409'")).toBeLessThan(at("update public.treatment_images t"));
    expect(up).not.toContain("'40001'");
  });

  it("refuses to roll back the schema once doing so would lose stored details", () => {
    expect(down.indexOf("lock table public.treatment_images")).toBeLessThan(down.indexOf("if exists"));
    expect(down.indexOf("raise exception '0490 rollback")).toBeLessThan(down.indexOf("drop column photo_title"));
    expect(down).toContain("or exists (select 1 from public.treatment_photo_gallery_details) then");
  });
});
