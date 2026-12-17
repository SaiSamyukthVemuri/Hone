import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import {
  adminQuery,
  asUser,
  closePool,
  seedSession,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";

// HON-305. Hone records probe consumption as one session_blocks row per physical
// probe: that row's probe_key plus its inventory lot link. Nothing deducts
// stock. "Reselect this probe" on a saved area writes a NEW row through the
// same create RPC and never updates the earlier one, so each physical probe has
// exactly one consumption row and earlier lot links stay as they were.

let studio: SeededStudio;
const F3 = "sterex-gold-two-piece-f3-short";

async function seedLot(lot: string, opts: { expiry?: string | null } = {}): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.record_keeping_sterile_items
       (id, studio_id, date_purchased, item_description, lot_number, probe_key, expiry_date)
     values ($1, $2, current_date, 'Synthetic probe box', $3, $4, $5)`,
    [id, studio.studioId, lot, F3, opts.expiry ?? null],
  );
  return id;
}

async function createProbeEntry(sessionId: string, itemId: string, lot: string): Promise<string> {
  return asUser(studio.userId, async (q) => {
    const r = await q(
      `select public.create_session_block_with_areas($1,$2,$3::jsonb,$4::jsonb) as id`,
      [
        studio.studioId,
        sessionId,
        JSON.stringify({
          primary_area: "Chin",
          probe_key: F3,
          probe_label: "Synthetic F3",
          probe_lot_number: lot,
          probe_lot_confirmed: true,
          probe_inventory_item_id: itemId,
        }),
        JSON.stringify([{ area: "Chin", laterality: "not_applicable" }]),
      ],
    );
    return r.rows[0].id as string;
  });
}

async function consumptionRows(sessionId: string, itemId: string) {
  const r = await adminQuery(
    `select id, probe_key, probe_lot_number, probe_lot_confirmed, probe_inventory_item_id, updated_at
       from public.session_blocks
      where session_id = $1 and probe_inventory_item_id = $2 and deleted_at is null
      order by sort_order`,
    [sessionId, itemId],
  );
  return r.rows;
}

beforeAll(async () => {
  studio = await seedStudio("hon305-reselect");
});
afterAll(async () => {
  await closePool();
});

describe("HON-305 reselect: one consumption row per physical probe", () => {
  it("a reselected probe adds exactly one row for the same lot and leaves the earlier row untouched", async () => {
    const { sessionId } = await seedSession(studio);
    const lot = await seedLot("SYN-RESELECT-1", { expiry: "2099-01-01" });
    const first = await createProbeEntry(sessionId, lot, "SYN-RESELECT-1");
    const [before] = await consumptionRows(sessionId, lot);

    const second = await createProbeEntry(sessionId, lot, "SYN-RESELECT-1");
    const rows = await consumptionRows(sessionId, lot);

    expect(rows.map((r) => r.id)).toEqual([first, second]);
    expect(rows[0]).toEqual(before);
    expect(rows[1]).toMatchObject({ probe_key: F3, probe_lot_number: "SYN-RESELECT-1", probe_inventory_item_id: lot });
  });

  it("works more than once in one session: three probes, three rows, one lot", async () => {
    const { sessionId } = await seedSession(studio);
    const lot = await seedLot("SYN-RESELECT-3");
    for (let i = 0; i < 3; i++) await createProbeEntry(sessionId, lot, "SYN-RESELECT-3");
    expect(await consumptionRows(sessionId, lot)).toHaveLength(3);
  });

  it("does not touch inventory: no quantity changes and the lot row is not updated", async () => {
    const { sessionId } = await seedSession(studio);
    const lot = await seedLot("SYN-RESELECT-INV");
    const read = () =>
      adminQuery(`select to_jsonb(i) as row from public.record_keeping_sterile_items i where id = $1`, [lot]);
    const before = (await read()).rows[0].row;
    await createProbeEntry(sessionId, lot, "SYN-RESELECT-INV");
    await createProbeEntry(sessionId, lot, "SYN-RESELECT-INV");
    expect((await read()).rows[0].row).toEqual(before);
  });

  it("discarding the lot later keeps both past entries linked", async () => {
    const { sessionId } = await seedSession(studio);
    const lot = await seedLot("SYN-RESELECT-DISC");
    await createProbeEntry(sessionId, lot, "SYN-RESELECT-DISC");
    await createProbeEntry(sessionId, lot, "SYN-RESELECT-DISC");
    await adminQuery(
      `update public.record_keeping_sterile_items set date_discarded = current_date where id = $1`,
      [lot],
    );
    const rows = await consumptionRows(sessionId, lot);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.probe_lot_number === "SYN-RESELECT-DISC")).toBe(true);
  });
});
