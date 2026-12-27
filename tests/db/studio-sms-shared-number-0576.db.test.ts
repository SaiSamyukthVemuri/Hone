import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

// Since 0663 nobody asks for the shared number. The requests of 0576 stay as a record that no role reads and nobody rewrites.
const DOWN = readFileSync("supabase/rollbacks/0576_studio_sms_shared_number_requests.down.sql", "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
const TABLE = "studio_sms_shared_number_requests";
let A: SeededStudio;

beforeAll(async () => {
  A = await seedStudio("shared-req-record");
  const consent = await adminQuery("insert into public.studio_sms_sender_owner_consents (studio_id, owner_user_id, consent_version, text_test_text, text_clients_opt_in, accepted_test_text, accepted_clients_opt_in, action, sms_display_name, help_contact) values ($1, $2, 'sms_sender_owner_consent_v1', 'a', 'b', true, true, 'select', 'Record studio', 'help@harness.local') returning id", [A.studioId, A.userId]);
  await adminQuery(`insert into public.${TABLE} (studio_id, consent_id, requested_by, status, decided_at, decided_by) values ($1, $2, $3, 'approved', now(), 'hone-ops:test')`, [A.studioId, consent.rows[0]!.id, A.userId]);
});
afterAll(closePool);

describe("0576: the old requests are a record", () => {
  it("no role reads or writes the table, and no browser role calls a command", async () => {
    for (const role of ["anon", "authenticated", "service_role"] as const) {
      await expect(asRole(role, (q) => q(`select * from public.${TABLE}`))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q(`update public.${TABLE} set status = 'approved'`))).rejects.toThrow(/permission denied/);
    }
    for (const role of ["anon", "authenticated"] as const) {
      await expect(asRole(role, (q) => q("select public.decide_studio_sms_shared_number(null, 'approved', 'owner', null)"))).rejects.toThrow(/permission denied/);
      await expect(asRole(role, (q) => q("select public.studio_sms_shared_number_state(null)"))).rejects.toThrow(/permission denied/);
    }
  });

  it("a decision is never rewritten or deleted, even by the table's owner", async () => {
    await expect(adminQuery(`update public.${TABLE} set status = 'awaiting_approval', decided_at = null, decided_by = null where studio_id = $1`, [A.studioId])).rejects.toThrow();
    await expect(adminQuery(`delete from public.${TABLE} where studio_id = $1`, [A.studioId])).rejects.toThrow();
    await expect(adminQuery(`truncate public.${TABLE}`)).rejects.toThrow();
  });

  it("an approval from then turns no text on", async () => {
    expect((await adminQuery("select state, by_itself from public.shared_texting_state($1)", [A.studioId])).rows[0]!.state).not.toBe("on");
  });

  it("the way down refuses while any request is on record", () => inRolledBackTx(async (q) => {
    await expect(q(DOWN)).rejects.toThrow(/0576 rollback refused/);
  }));
});
