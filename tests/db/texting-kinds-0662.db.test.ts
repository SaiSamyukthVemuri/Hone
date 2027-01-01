import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { adminQuery, asRole, closePool, seedStudio, type SeededStudio, type UserQuery } from "./helpers/harness";
import { inRolledBackTx } from "./helpers/deploy-first";

const DOWN = readFileSync("supabase/rollbacks/0662_texting_kinds_at_approval.down.sql", "utf8").replace(/^begin;$/m, "").replace(/^commit;$/m, "");
let S: SeededStudio;
let canada: Record<string, unknown>;
const setCanada = (row: Record<string, unknown>) =>
  adminQuery("update public.shared_texting_switch set is_open = $1, first_opened_at = $2, changed_at = $3, changed_by = $4", [row.is_open, row.first_opened_at, row.changed_at, row.changed_by]);
// Another file may have opened Canada on this stack, and a studio made after that starts with its texts on.
beforeAll(async () => {
  canada = (await adminQuery("select is_open, first_opened_at::text, changed_at::text, changed_by from public.shared_texting_switch")).rows[0]!;
  await setCanada({ is_open: false, first_opened_at: null, changed_at: null, changed_by: null });
  S = await seedStudio("texting-kinds");
});
afterAll(async () => { await setCanada(canada); await closePool(); });

const value = async <T>(q: UserQuery, sql: string, params: unknown[] = []) => Object.values((await q(sql, params)).rows[0] as object)[0] as T;
const choose = (q: UserQuery, ...kinds: [boolean, boolean, boolean]) => value<string>(q, "select public.choose_studio_texts($1, $2, $3, $4)", [S.studioId, ...kinds]);
const read = (q: UserQuery) => value<{ open: boolean; chosen: unknown }>(q, "select public.studio_text_choice($1)", [S.studioId]);
const switches = async (q: UserQuery) => Object.values((await q("select send_confirmation_sms, send_24h_sms_reminders, send_2h_sms_reminders from public.studios where id = $1", [S.studioId])).rows[0] as object);
const waitingNumber = async (q: UserQuery) => {
  const hex = () => randomBytes(16).toString("hex");
  const phone = `+1833${randomInt(200, 999)}${randomInt(1000, 9999)}`;
  const sender = await value<string>(q, `insert into public.studio_sms_senders (studio_id, status, claimed_phone_number, phone_number, phone_number_sid, messaging_service_sid, provisioned_at,
      provisioning_claim_key, provisioning_claim_at, provisioning_claim_by_practitioner_id)
    select $1, 'awaiting_verification', $2, $2, $3, $4, now(), $5, now(), p.id from public.practitioners p where p.studio_id = $1 and p.role = 'owner' returning id`,
    [S.studioId, phone, `PN${hex()}`, `MG${hex()}`, `hone-sms-${hex()}`]);
  await q(`insert into public.studio_sms_sender_registrations (studio_id, sender_id, phone_number, kind, status, provider_reference) values ($1, $2, $3, 'toll_free_verification', 'approved', 'HHx')`, [S.studioId, sender, phone]);
  return { sender, phone };
};
const activate = async (q: UserQuery) => {
  const { sender, phone } = await waitingNumber(q);
  expect(await value(q, "select public.activate_verified_studio_sms_sender($1, $2, $3)", [S.studioId, sender, phone])).toBe("activated");
  return sender;
};

describe("0662: the chosen texts start with the approval", () => {
  it.each<[boolean, boolean, boolean]>([[true, true, false], [false, true, true], [false, false, false]])("exactly %s, %s, %s, and nothing before it", async (...kinds) => {
    await inRolledBackTx(async (q) => {
      expect(await choose(q, ...kinds)).toBe("saved");
      expect(await switches(q), "nothing is on before the approval").toEqual([false, false, false]);
      await activate(q);
      expect(await switches(q)).toEqual(kinds);
    });
  });
  it("the last choice counts, and it is shown until the approval", async () => {
    await inRolledBackTx(async (q) => {
      expect(await read(q)).toEqual({ open: true, chosen: null });
      await choose(q, true, true, true);
      await choose(q, true, false, false);
      expect(await read(q)).toEqual({ open: true, chosen: { send_confirmation_sms: true, send_24h_sms_reminders: false, send_2h_sms_reminders: false } });
      await activate(q);
      expect(await switches(q)).toEqual([true, false, false]);
      expect((await read(q)).open).toBe(false);
      expect(await choose(q, true, true, true)).toBe("not_open");
    });
  });
  it("it happens once: what the owner switches off later stays off when the number comes back after a stop", async () => {
    await inRolledBackTx(async (q) => {
      await choose(q, true, true, true);
      const sender = await activate(q);
      await q("update public.studios set send_confirmation_sms = false, send_24h_sms_reminders = false where id = $1", [S.studioId]);
      await q("update public.studio_sms_senders set status = 'suspended' where id = $1", [sender]);
      await q("update public.studio_sms_senders set status = 'active' where id = $1", [sender]);
      expect(await switches(q)).toEqual([false, false, true]);
    });
  });
  it("without a choice the approval changes no switch, neither on nor off", async () => {
    await inRolledBackTx(async (q) => {
      await q("update public.studios set send_2h_sms_reminders = true where id = $1", [S.studioId]);
      await activate(q);
      expect(await switches(q)).toEqual([false, false, true]);
    });
  });
  it("a studio from before 0661 can record no choice, so its switches never change", async () => {
    await inRolledBackTx(async (q) => {
      await q("insert into public.studios_made_before (moment, studio_id) values ('texting_release', $1)", [S.studioId]);
      await q("update public.studios set created_at = now() + interval '1 year' where id = $1", [S.studioId]);
      expect(await choose(q, true, true, true)).toBe("not_open");
      expect(await read(q)).toEqual({ open: false, chosen: null });
      await activate(q);
      expect(await switches(q)).toEqual([false, false, false]);
    });
  });
});

describe("0662: access and the way back", () => {
  it.each(["anon", "authenticated"] as const)("%s can run no command and read no table", async (role) => {
    for (const sql of ["select public.choose_studio_texts(gen_random_uuid(), true, true, true)", "select public.studio_text_choice(gen_random_uuid())", "select 1 from public.studio_text_choices"]) {
      await expect(asRole(role, (q) => q(sql, [])), sql).rejects.toMatchObject({ code: "42501" });
    }
  });
  it("the way back is refused while a choice waits, and leaves switched-on texts as they are", async () => {
    await inRolledBackTx(async (q) => {
      await choose(q, true, true, false);
      await expect(q(DOWN)).rejects.toMatchObject({ code: "23514" });
    });
    await inRolledBackTx(async (q) => {
      await choose(q, true, true, false);
      await activate(q);
      await q(DOWN);
      expect(await value(q, "select to_regclass('public.studio_text_choices')")).toBeNull();
      expect(await switches(q)).toEqual([true, true, false]);
    });
  });
});
