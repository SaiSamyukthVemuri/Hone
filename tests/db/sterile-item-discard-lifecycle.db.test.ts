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

const F3 = "sterex-gold-two-piece-f3-short";

let a: SeededStudio;
let b: SeededStudio;

async function seedItem(
  studio: SeededStudio,
  opts: {
    lot: string;
    probeKey?: string | null;
    expiry?: string | null;
    discarded?: string | null;
  },
): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.record_keeping_sterile_items
       (id, studio_id, date_purchased, item_description, lot_number, probe_key,
        expiry_date, date_discarded)
     values ($1,$2,'2026-01-01','Sterex probe box',$3,$4,$5,$6)`,
    [
      id,
      studio.studioId,
      opts.lot,
      "probeKey" in opts ? opts.probeKey : F3,
      opts.expiry ?? null,
      opts.discarded ?? null,
    ],
  );
  return id;
}

beforeAll(async () => {
  a = await seedStudio("rk-discard-a");
  b = await seedStudio("rk-discard-b");
});

afterAll(async () => {
  await closePool();
});

describe("0182 schema — additive, nullable, no default", () => {
  it("the column exists as a nullable date with no default", async () => {
    const r = await adminQuery(
      `select data_type, is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public'
          and table_name   = 'record_keeping_sterile_items'
          and column_name  = 'date_discarded'`,
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].data_type).toBe("date");
    expect(r.rows[0].is_nullable).toBe("YES");
    expect(r.rows[0].column_default).toBeNull();
  });

  it("matches the record_keeping_disinfectants precedent exactly", async () => {
    const r = await adminQuery(
      `select table_name, data_type, is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public'
          and column_name  = 'date_discarded'
          and table_name in ('record_keeping_sterile_items',
                             'record_keeping_disinfectants')
        order by table_name`,
    );
    expect(r.rowCount).toBe(2);
    const [disinfectant, sterile] = r.rows;
    expect(sterile.data_type).toBe(disinfectant.data_type);
    expect(sterile.is_nullable).toBe(disinfectant.is_nullable);
    expect(sterile.column_default).toBe(disinfectant.column_default);
  });

  it("an item inserted WITHOUT the column reads back NULL — existing rows are untouched", async () => {
    const id = randomUUID();
    await adminQuery(
      `insert into public.record_keeping_sterile_items
         (id, studio_id, date_purchased, item_description)
       values ($1,$2,'2026-01-01','legacy box')`,
      [id, a.studioId],
    );
    const r = await adminQuery(
      "select date_discarded from public.record_keeping_sterile_items where id=$1",
      [id],
    );
    expect(r.rows[0].date_discarded).toBeNull();
  });

  it("no CHECK constraint blocks a back-dated or future-dated correction", async () => {
    const before = await seedItem(a, { lot: "LOT-BACKDATE", discarded: "2020-01-01" });
    const after = await seedItem(a, { lot: "LOT-FUTURE", discarded: "2099-01-01" });
    const r = await adminQuery(
      "select id from public.record_keeping_sterile_items where id = any($1)",
      [[before, after]],
    );
    expect(r.rowCount).toBe(2);
  });
});

describe("historical truth survives a discard", () => {
  it("#5 a session that used the item stays valid, linked and resolvable AFTER discard", async () => {
    const item = await seedItem(a, { lot: "LOT-HIST-1" });
    const { sessionId } = await seedSession(a);
    const blockId = await asUser(a.userId, async (q) => {
      const r = await q(
        `select public.create_session_block_with_areas($1,$2,$3::jsonb,$4::jsonb) as id`,
        [
          a.studioId,
          sessionId,
          JSON.stringify({
            probe_key: F3,
            probe_inventory_item_id: item,
            probe_lot_number: "LOT-HIST-1",
            probe_lot_confirmed: true,
          }),
          "[]",
        ],
      );
      return r.rows[0].id as string;
    });

    await adminQuery(
      "update public.record_keeping_sterile_items set date_discarded='2026-07-10' where id=$1",
      [item],
    );

    const block = await asUser(a.userId, (q) =>
      q(
        `select b.probe_inventory_item_id, b.probe_lot_number, i.date_discarded
           from public.session_blocks b
           join public.record_keeping_sterile_items i
             on i.id = b.probe_inventory_item_id
          where b.id = $1`,
        [blockId],
      ),
    );
    expect(block.rowCount).toBe(1);
    expect(block.rows[0].probe_inventory_item_id).toBe(item);
    expect(block.rows[0].probe_lot_number).toBe("LOT-HIST-1");
    expect(block.rows[0].date_discarded).not.toBeNull();
  });

  it("#6 lot traceability still finds a discarded item", async () => {
    const item = await seedItem(a, { lot: "LOT-TRACE-9", discarded: "2026-07-10" });
    const r = await asUser(a.userId, (q) =>
      q(
        `select id, date_discarded
           from public.record_keeping_sterile_items
          where studio_id = $1 and lot_number ilike $2`,
        [a.studioId, "LOT-TRACE-9"],
      ),
    );
    expect(r.rows.map((x) => x.id)).toContain(item);
  });

  it("#7 the historical record-keeping list still includes a discarded item", async () => {
    const kept = await seedItem(a, { lot: "LOT-LIST-KEPT", discarded: "2026-07-10" });
    const live = await seedItem(a, { lot: "LOT-LIST-LIVE" });
    const r = await asUser(a.userId, (q) =>
      q(
        `select id from public.record_keeping_sterile_items
          where studio_id = $1
          order by date_purchased desc`,
        [a.studioId],
      ),
    );
    const ids = r.rows.map((x) => x.id);
    expect(ids).toContain(kept);
    expect(ids).toContain(live);
  });

  it("#8 the export's exact column list still resolves for a discarded row", async () => {
    const item = await seedItem(a, { lot: "LOT-EXPORT", discarded: "2026-07-10" });
    const r = await asUser(a.userId, (q) =>
      q(
        `select id, date_purchased, item_description, manufacturer_name,
                amount_purchased, lot_number, expiry_date, date_discarded,
                notes, created_by_practitioner_id, created_at, updated_at
           from public.record_keeping_sterile_items
          where id = $1`,
        [item],
      ),
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].date_discarded).not.toBeNull();
  });

  it("discard is NOT deletion — the table still ships no DELETE policy", async () => {
    const r = await adminQuery(
      `select cmd from pg_policies
        where schemaname='public' and tablename='record_keeping_sterile_items'
        order by cmd`,
    );
    const cmds = r.rows.map((x) => String(x.cmd).toUpperCase());
    expect(cmds).not.toContain("DELETE");
    expect(cmds).not.toContain("ALL");
    expect(cmds).toContain("SELECT");
    expect(cmds).toContain("UPDATE");
  });
});

describe("#9 tenancy — no studio may inspect or mark another studio's inventory", () => {
  it("studio B cannot READ studio A's discard state", async () => {
    const item = await seedItem(a, { lot: "LOT-TENANT-R", discarded: "2026-07-10" });
    const r = await asUser(b.userId, (q) =>
      q(
        "select id, date_discarded from public.record_keeping_sterile_items where id=$1",
        [item],
      ),
    );
    expect(r.rowCount).toBe(0);
  });

  it("studio B cannot DISCARD studio A's item", async () => {
    const item = await seedItem(a, { lot: "LOT-TENANT-W" });
    const upd = await asUser(b.userId, (q) =>
      q(
        "update public.record_keeping_sterile_items set date_discarded='2026-07-10' where id=$1",
        [item],
      ),
    );
    expect(upd.rowCount).toBe(0);
    const check = await adminQuery(
      "select date_discarded from public.record_keeping_sterile_items where id=$1",
      [item],
    );
    expect(check.rows[0].date_discarded).toBeNull();
  });

  it("studio B cannot UNDISCARD studio A's item either", async () => {
    const item = await seedItem(a, { lot: "LOT-TENANT-U", discarded: "2026-07-10" });
    const upd = await asUser(b.userId, (q) =>
      q(
        "update public.record_keeping_sterile_items set date_discarded=null where id=$1",
        [item],
      ),
    );
    expect(upd.rowCount).toBe(0);
    const check = await adminQuery(
      "select date_discarded from public.record_keeping_sterile_items where id=$1",
      [item],
    );
    expect(check.rows[0].date_discarded).not.toBeNull();
  });

  it("POSITIVE CONTROL: studio A's OWN member can discard and undiscard it", async () => {
    const item = await seedItem(a, { lot: "LOT-TENANT-OK" });
    const set = await asUser(a.userId, (q) =>
      q(
        "update public.record_keeping_sterile_items set date_discarded='2026-07-10' where id=$1",
        [item],
      ),
    );
    expect(set.rowCount).toBe(1);
    const clear = await asUser(a.userId, (q) =>
      q(
        "update public.record_keeping_sterile_items set date_discarded=null where id=$1",
        [item],
      ),
    );
    expect(clear.rowCount).toBe(1);
    const check = await adminQuery(
      "select date_discarded from public.record_keeping_sterile_items where id=$1",
      [item],
    );
    expect(check.rows[0].date_discarded).toBeNull();
  });
});

const LIFECYCLE_SQL = `
  select id, expiry_date, date_discarded
  from public.record_keeping_sterile_items
  where studio_id = $1
    and id = any($2)
`;

describe("identity lifecycle authority — independent of the picker projection", () => {
  it("resolves an UNCLASSIFIED (probe_key NULL) discarded item — the Finding C case", async () => {
    const item = await seedItem(a, {
      lot: "LOT-UNCLASSIFIED",
      probeKey: null,
      discarded: "2026-07-10",
    });
    const r = await asUser(a.userId, (q) =>
      q(LIFECYCLE_SQL, [a.studioId, [item]]),
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].date_discarded).not.toBeNull();
  });

  it("resolves an item whose LOT NUMBER is blank — also dropped by the picker", async () => {
    const item = await seedItem(a, { lot: "", discarded: "2026-07-10" });
    const r = await asUser(a.userId, (q) =>
      q(LIFECYCLE_SQL, [a.studioId, [item]]),
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].date_discarded).not.toBeNull();
  });

  it("is STUDIO-SCOPED: a cross-studio id resolves to nothing (-> unknown -> fail closed)", async () => {
    const foreign = await seedItem(b, {
      lot: "LOT-FOREIGN",
      discarded: "2026-07-10",
    });
    const r = await asUser(a.userId, (q) =>
      q(LIFECYCLE_SQL, [a.studioId, [foreign]]),
    );
    expect(r.rowCount).toBe(0);
  });

  it("POSITIVE CONTROL: an own-studio CURRENT item resolves with a clean lifecycle", async () => {
    const item = await seedItem(a, { lot: "LOT-LIVE-AUTH", expiry: "2099-01-01" });
    const r = await asUser(a.userId, (q) =>
      q(LIFECYCLE_SQL, [a.studioId, [item]]),
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].date_discarded).toBeNull();
    expect(new Date(r.rows[0].expiry_date).toISOString().slice(0, 10)).toBe(
      "2099-01-01",
    );
  });

  it("resolves a BOUNDED SET in one round trip, and only the ids asked for", async () => {
    const one = await seedItem(a, { lot: "SET-1", discarded: "2026-07-10" });
    const two = await seedItem(a, { lot: "SET-2", expiry: "2099-01-01" });
    const unasked = await seedItem(a, { lot: "SET-3" });
    const r = await asUser(a.userId, (q) =>
      q(LIFECYCLE_SQL, [a.studioId, [one, two]]),
    );
    const ids = r.rows.map((x) => x.id);
    expect(ids).toHaveLength(2);
    expect(ids).toContain(one);
    expect(ids).toContain(two);
    expect(ids).not.toContain(unasked);
  });
});

describe("#10 the lifecycle transition is auditable within the EXISTING audit model", () => {
  it("discarding writes an audit event naming date_discarded with old/new values", async () => {
    const item = await seedItem(a, { lot: "LOT-AUDIT-1" });
    await asUser(a.userId, (q) =>
      q(
        "update public.record_keeping_sterile_items set date_discarded='2026-07-10' where id=$1",
        [item],
      ),
    );
    const r = await adminQuery(
      `select action, changed_fields, changes, actor_user_id
         from public.record_keeping_audit_events
        where record_type='sterile_item' and record_id=$1 and action='updated'
        order by created_at desc
        limit 1`,
      [item],
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].changed_fields).toContain("date_discarded");
    expect(r.rows[0].changes.date_discarded.old).toBeNull();
    expect(r.rows[0].changes.date_discarded.new).toBe("2026-07-10");
    expect(r.rows[0].actor_user_id).toBe(a.userId);
  });

  it("UNDISCARDING is audited too — the correction cannot be made silently", async () => {
    const item = await seedItem(a, { lot: "LOT-AUDIT-2", discarded: "2026-07-10" });
    await asUser(a.userId, (q) =>
      q(
        "update public.record_keeping_sterile_items set date_discarded=null where id=$1",
        [item],
      ),
    );
    const r = await adminQuery(
      `select changed_fields, changes
         from public.record_keeping_audit_events
        where record_type='sterile_item' and record_id=$1 and action='updated'
        order by created_at desc
        limit 1`,
      [item],
    );
    expect(r.rowCount).toBe(1);
    expect(r.rows[0].changed_fields).toContain("date_discarded");
    expect(r.rows[0].changes.date_discarded.old).toBe("2026-07-10");
    expect(r.rows[0].changes.date_discarded.new).toBeNull();
  });

  it("an update that does NOT touch the lifecycle writes no date_discarded diff", async () => {
    const item = await seedItem(a, { lot: "LOT-AUDIT-3" });
    await asUser(a.userId, (q) =>
      q(
        "update public.record_keeping_sterile_items set item_description='renamed box' where id=$1",
        [item],
      ),
    );
    const r = await adminQuery(
      `select changed_fields from public.record_keeping_audit_events
        where record_type='sterile_item' and record_id=$1 and action='updated'
        order by created_at desc limit 1`,
      [item],
    );
    expect(r.rows[0].changed_fields).toContain("item_description");
    expect(r.rows[0].changed_fields).not.toContain("date_discarded");
  });
});
