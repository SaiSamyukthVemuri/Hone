import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  asUser,
  closePool,
  seedStudio,
  type SeededStudio,
} from "./helpers/harness";
import { randomUUID } from "node:crypto";

const FILTER_SQL = `
  select id, expiry_date
  from public.record_keeping_sterile_items
  where studio_id = $1
    and date_discarded is null
    and expiry_date is not null
    and expiry_date <= $2
  order by expiry_date asc
`;

const TODAY = "2026-07-02";
const HORIZON = "2026-08-01";

let a: SeededStudio;
let b: SeededStudio;

const ids = {
  expired: randomUUID(), // before today → in horizon
  today: randomUUID(), // == today → in horizon
  soon: randomUUID(), // within 30d → in horizon
  boundary: randomUUID(), // == horizon (today+30) → in horizon (<=)
  future: randomUUID(), // beyond horizon → EXCLUDED
  noExpiry: randomUUID(), // null expiry → EXCLUDED
  discardedExpired: randomUUID(), // expired BUT discarded → EXCLUDED
};
const bId = randomUUID();

async function insertSterile(
  studio: SeededStudio,
  id: string,
  expiry: string | null,
  discarded: string | null = null,
) {
  await adminQuery(
    `insert into public.record_keeping_sterile_items
       (id, studio_id, date_purchased, item_description, expiry_date, date_discarded)
     values ($1,$2,'2026-01-01','probe box',$3,$4)`,
    [id, studio.studioId, expiry, discarded],
  );
}

beforeAll(async () => {
  a = await seedStudio("rk-expiring-a");
  b = await seedStudio("rk-expiring-b");
  await insertSterile(a, ids.expired, "2026-06-01");
  await insertSterile(a, ids.today, TODAY);
  await insertSterile(a, ids.soon, "2026-07-20");
  await insertSterile(a, ids.boundary, HORIZON);
  await insertSterile(a, ids.future, "2026-09-15");
  await insertSterile(a, ids.noExpiry, null);
  await insertSterile(a, ids.discardedExpired, "2026-06-01", "2026-06-20");
  await insertSterile(b, bId, "2026-06-01");
});

afterAll(async () => {
  await closePool();
});

describe("getExpiringSterileItems filter on the real migrated DB (RLS-scoped)", () => {
  it("returns expired + today + within-horizon (incl. the horizon boundary), asc by expiry", async () => {
    const res = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    const got = res.rows.map((r) => r.id);
    expect(got).toEqual([ids.expired, ids.today, ids.soon, ids.boundary]);
  });

  it("excludes rows with no expiry_date", async () => {
    const res = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    expect(res.rows.map((r) => r.id)).not.toContain(ids.noExpiry);
  });

  it("excludes an EXPIRED item once it is recorded as discarded (0182)", async () => {
    const res = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    expect(res.rows.map((r) => r.id)).not.toContain(ids.discardedExpired);
  });

  it("POSITIVE CONTROL: the identically-expired UNdiscarded item still warns", async () => {
    const res = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    expect(res.rows.map((r) => r.id)).toContain(ids.expired);
  });

  it("NEGATIVE CONTROL: the row still EXISTS and is readable — discard is not deletion", async () => {
    const res = await asUser(a.userId, (q) =>
      q(
        `select id, expiry_date, date_discarded
           from public.record_keeping_sterile_items
          where id = $1`,
        [ids.discardedExpired],
      ),
    );
    expect(res.rowCount).toBe(1);
    expect(res.rows[0].date_discarded).not.toBeNull();
  });

  it("a CLEARED discard restores the warning (undiscard is reversible, 0182)", async () => {
    await adminQuery(
      "update public.record_keeping_sterile_items set date_discarded = null where id = $1",
      [ids.discardedExpired],
    );
    const back = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    expect(back.rows.map((r) => r.id)).toContain(ids.discardedExpired);

    await adminQuery(
      "update public.record_keeping_sterile_items set date_discarded = '2026-06-20' where id = $1",
      [ids.discardedExpired],
    );
    const gone = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    expect(gone.rows.map((r) => r.id)).not.toContain(ids.discardedExpired);
  });

  it("excludes a future expiry beyond the horizon", async () => {
    const res = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    expect(res.rows.map((r) => r.id)).not.toContain(ids.future);
  });

  it("is studio-scoped: never returns another studio's expired item (RLS + filter)", async () => {
    const res = await asUser(a.userId, (q) =>
      q(FILTER_SQL, [a.studioId, HORIZON]),
    );
    expect(res.rows.map((r) => r.id)).not.toContain(bId);

    const rls = await asUser(a.userId, (q) =>
      q(
        "select id from public.record_keeping_sterile_items where id = $1",
        [bId],
      ),
    );
    expect(rls.rowCount).toBe(0);
  });

  it("studio B sees its own expired row but none of A's", async () => {
    const res = await asUser(b.userId, (q) =>
      q(FILTER_SQL, [b.studioId, HORIZON]),
    );
    const got = res.rows.map((r) => r.id);
    expect(got).toEqual([bId]);
    for (const id of Object.values(ids)) expect(got).not.toContain(id);
  });
});
