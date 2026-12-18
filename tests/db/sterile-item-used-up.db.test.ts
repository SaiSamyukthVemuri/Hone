import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminQuery,
  asRole,
  asUser,
  closePool,
  seedMember,
  seedSession,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

// HON-307 / 0518: mark a probe lot used up and undo it, attributed to the
// acting practitioner, for any active member of the lot's studio only.

let a: SeededStudio;
let b: SeededStudio;
const F3 = "sterex-gold-two-piece-f3-short";

async function seedLot(studio: SeededStudio, lot: string): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.record_keeping_sterile_items
       (id, studio_id, date_purchased, item_description, lot_number, probe_key, expiry_date)
     values ($1, $2, current_date, 'Synthetic probe box', $3, $4, '2099-01-01')`,
    [id, studio.studioId, lot, F3],
  );
  return id;
}

async function setUsedUp(userId: string, studio: SeededStudio, itemId: string, usedUp: boolean) {
  return asUser(userId, async (q) => {
    const r = await q(`select * from public.set_sterile_item_used_up($1, $2, $3)`, [studio.studioId, itemId, usedUp]);
    return r.rows[0] as { result: string; used_up_on: string | null };
  });
}

async function lotRow(itemId: string) {
  const r = await adminQuery(
    `select used_up_on::text as used_up_on, used_up_by_practitioner_id from public.record_keeping_sterile_items where id = $1`,
    [itemId],
  );
  return r.rows[0] as { used_up_on: string | null; used_up_by_practitioner_id: string | null };
}

beforeAll(async () => {
  a = await seedStudio("usedup-a");
  b = await seedStudio("usedup-b");
});
afterAll(async () => {
  await closePool();
});

describe("0518 mark and undo", () => {
  it("marks a lot used up on the studio's date, attributed to the acting practitioner", async () => {
    const lot = await seedLot(a, "SYN-UU-1");
    const res = await setUsedUp(a.userId, a, lot, true);
    expect(res.result).toBe("marked");
    const row = await lotRow(lot);
    expect(row.used_up_on).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(row.used_up_on).not.toBeNull();
    expect(row.used_up_by_practitioner_id).toBe(a.practitionerId);
  });

  it("marking twice keeps the first mark; undo clears both the date and who marked it", async () => {
    const lot = await seedLot(a, "SYN-UU-2");
    const member = await seedMember(a, "uu-member");
    await setUsedUp(a.userId, a, lot, true);
    expect((await setUsedUp(member.userId, a, lot, true)).result).toBe("unchanged");
    expect((await lotRow(lot)).used_up_by_practitioner_id).toBe(a.practitionerId);
    expect((await setUsedUp(member.userId, a, lot, false)).result).toBe("undone");
    expect(await lotRow(lot)).toEqual({ used_up_on: null, used_up_by_practitioner_id: null });
    expect((await setUsedUp(member.userId, a, lot, false)).result).toBe("unchanged");
  });

  it("is audited by the existing record-keeping trigger", async () => {
    const lot = await seedLot(a, "SYN-UU-AUDIT");
    await setUsedUp(a.userId, a, lot, true);
    const r = await adminQuery(
      `select count(*)::int as n from public.record_keeping_audit_events
        where record_id = $1 and 'used_up_on' = any(changed_fields)`,
      [lot],
    );
    expect(r.rows[0].n).toBeGreaterThanOrEqual(1);
  });
});

describe("0518 permissions", () => {
  it("another studio's member cannot mark the lot, and it stays unmarked", async () => {
    const lot = await seedLot(a, "SYN-UU-X");
    expect((await setUsedUp(b.userId, a, lot, true)).result).toBe("not_member");
    expect((await lotRow(lot)).used_up_on).toBeNull();
  });

  it("a lot id from another studio is not found under your own studio", async () => {
    const lot = await seedLot(a, "SYN-UU-Y");
    expect((await setUsedUp(b.userId, b, lot, true)).result).toBe("not_found");
    expect((await lotRow(lot)).used_up_on).toBeNull();
  });

  it("an inactive practitioner is refused", async () => {
    const lot = await seedLot(a, "SYN-UU-INACTIVE");
    const member = await seedMember(a, "uu-inactive");
    await adminQuery(`update public.practitioners set active = false where id = $1`, [member.practitionerId]);
    const r = await setUsedUp(member.userId, a, lot, true).catch(() => null);
    expect(r?.result ?? "raised").not.toBe("marked");
    expect((await lotRow(lot)).used_up_on).toBeNull();
  });

  it("only authenticated may execute the command", async () => {
    for (const role of ["anon", "service_role"] as const) {
      const can = await asRole(role, async (q) =>
        (await q(`select has_function_privilege('public.set_sterile_item_used_up(uuid, uuid, boolean)', 'execute') as ok`)).rows[0].ok,
      );
      expect(can, role).toBe(false);
    }
    const r = await adminQuery(`select has_function_privilege('authenticated', 'public.set_sterile_item_used_up(uuid, uuid, boolean)', 'execute') as ok`);
    expect(r.rows[0].ok).toBe(true);
  });

  it("refuses a used-up-by without a date, and a marker from another studio", async () => {
    const lot = await seedLot(a, "SYN-UU-CHK");
    await expect(
      adminQuery(`update public.record_keeping_sterile_items set used_up_by_practitioner_id = $1 where id = $2`, [a.practitionerId, lot]),
    ).rejects.toThrow();
    await expect(
      adminQuery(`update public.record_keeping_sterile_items set used_up_on = current_date, used_up_by_practitioner_id = $1 where id = $2`, [b.practitionerId, lot]),
    ).rejects.toThrow();
  });
});

describe("0518 exclusion keeps history", () => {
  it("a past chart entry keeps its lot link and snapshot after the lot is marked used up", async () => {
    const lot = await seedLot(a, "SYN-UU-HIST");
    const { sessionId } = await seedSession(a);
    const blockId = randomUUID();
    await adminQuery(
      `insert into public.session_blocks (id, studio_id, session_id, sort_order, primary_area, probe_key, probe_lot_number, probe_lot_confirmed, probe_inventory_item_id)
       values ($1, $2, $3, 2, 'Chin', $4, 'SYN-UU-HIST', true, $5)`,
      [blockId, a.studioId, sessionId, F3, lot],
    );
    const before = (await adminQuery(`select to_jsonb(b) as row from public.session_blocks b where id = $1`, [blockId])).rows[0].row;
    await setUsedUp(a.userId, a, lot, true);
    const after = (await adminQuery(`select to_jsonb(b) as row from public.session_blocks b where id = $1`, [blockId])).rows[0].row;
    expect(after).toEqual(before);
  });

  it("current-stock reads exclude a used-up lot (the app's filter)", async () => {
    const lot = await seedLot(a, "SYN-UU-CUR");
    await setUsedUp(a.userId, a, lot, true);
    const r = await asUser(a.userId, (q) =>
      q(
        `select id from public.record_keeping_sterile_items
          where studio_id = $1 and id = $2 and date_discarded is null and used_up_on is null`,
        [a.studioId, lot],
      ),
    );
    expect(r.rows).toHaveLength(0);
  });
});

describe("0518 used-up attribution has one writer", () => {
  it("a member's direct UPDATE of the used-up columns is refused and changes nothing", async () => {
    const lot = await seedLot(a, "SYN-UU-DIRECT-1");
    const colleague = await seedMember(a, "usedup-direct");
    await expect(
      asUser(a.userId, (q) => q(
        `update public.record_keeping_sterile_items set used_up_on = '2020-01-01', used_up_by_practitioner_id = $2 where id = $1`,
        [lot, colleague.practitionerId],
      )),
    ).rejects.toThrow(/used_up/);
    expect(await lotRow(lot)).toEqual({ used_up_on: null, used_up_by_practitioner_id: null });
  });

  it("a member cannot clear or re-attribute a mark directly either", async () => {
    const lot = await seedLot(a, "SYN-UU-DIRECT-2");
    await setUsedUp(a.userId, a, lot, true);
    const before = await lotRow(lot);
    await expect(asUser(a.userId, (q) => q(`update public.record_keeping_sterile_items set used_up_on = null, used_up_by_practitioner_id = null where id = $1`, [lot]))).rejects.toThrow(/used_up/);
    expect(await lotRow(lot)).toEqual(before);
  });

  it("a member's direct INSERT cannot arrive already marked", async () => {
    await expect(
      asUser(a.userId, (q) => q(
        `insert into public.record_keeping_sterile_items (id, studio_id, date_purchased, item_description, lot_number, probe_key, expiry_date, used_up_on, used_up_by_practitioner_id)
         values ($1, $2, current_date, 'Synthetic probe box', 'SYN-UU-DIRECT-3', $3, '2099-01-01', '2020-01-01', $4)`,
        [randomUUID(), a.studioId, F3, a.practitionerId],
      )),
    ).rejects.toThrow(/used_up/);
  });

  it("ordinary edits to the lot's other fields still work, marked or not", async () => {
    const lot = await seedLot(a, "SYN-UU-DIRECT-4");
    await setUsedUp(a.userId, a, lot, true);
    await asUser(a.userId, (q) => q(`update public.record_keeping_sterile_items set notes = 'box opened' where id = $1`, [lot]));
    const r = await adminQuery(`select notes, used_up_on is not null as marked from public.record_keeping_sterile_items where id = $1`, [lot]);
    expect(r.rows[0]).toEqual({ notes: "box opened", marked: true });
  });
});
