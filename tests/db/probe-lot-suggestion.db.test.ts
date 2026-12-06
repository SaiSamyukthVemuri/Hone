import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  adminQuery,
  closePool,
  seedStudio,
  seedSession,
  type SeededStudio,
} from "./helpers/harness";
import { randomUUID } from "node:crypto";

const QUERY = `
  select probe_key, probe_lot_number, probe_lot_confirmed, created_at
  from public.session_blocks
  where studio_id = $1
    and probe_key is not null
    and probe_lot_number is not null
    and deleted_at is null
  order by probe_key asc, probe_lot_confirmed desc, created_at desc
`;

function reduce(
  rows: Array<{ probe_key: string | null; probe_lot_number: string | null }>,
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const row of rows) {
    const key = row.probe_key?.trim();
    const lot = row.probe_lot_number?.trim();
    if (!key || !lot) continue;
    if (!(key in map)) map[key] = lot;
  }
  return map;
}

let a: SeededStudio;
let b: SeededStudio;
let aSession: string;
let bSession: string;

async function insertBlock(
  studio: SeededStudio,
  sessionId: string,
  opts: {
    probeKey: string | null;
    lot: string | null;
    confirmed: boolean;
    createdAt: string;
    deleted?: boolean;
  },
): Promise<void> {
  await adminQuery(
    `insert into public.session_blocks
       (id, studio_id, session_id, probe_key, probe_lot_number, probe_lot_confirmed, created_at, deleted_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      randomUUID(),
      studio.studioId,
      sessionId,
      opts.probeKey,
      opts.lot,
      opts.confirmed,
      opts.createdAt,
      opts.deleted ? opts.createdAt : null,
    ],
  );
}

beforeAll(async () => {
  a = await seedStudio("probe-lot-a");
  b = await seedStudio("probe-lot-b");
  aSession = (await seedSession(a)).sessionId;
  bSession = (await seedSession(b)).sessionId;

  await insertBlock(a, aSession, { probeKey: "X", lot: "L2", confirmed: true, createdAt: "2026-01-01T00:00:00Z" });
  await insertBlock(a, aSession, { probeKey: "X", lot: "L1", confirmed: false, createdAt: "2026-06-01T00:00:00Z" });
  await insertBlock(a, aSession, { probeKey: "Y", lot: "L3", confirmed: false, createdAt: "2026-03-01T00:00:00Z" });
  await insertBlock(a, aSession, { probeKey: "X", lot: "   ", confirmed: false, createdAt: "2026-07-01T00:00:00Z" });
  await insertBlock(a, aSession, { probeKey: null, lot: "L9", confirmed: true, createdAt: "2026-07-01T00:00:00Z" });
  await insertBlock(a, aSession, { probeKey: "Z", lot: "L6", confirmed: true, createdAt: "2026-05-01T00:00:00Z", deleted: true });

  await insertBlock(b, bSession, { probeKey: "X", lot: "STUDIO_B_LOT", confirmed: true, createdAt: "2026-06-15T00:00:00Z" });
});

afterAll(async () => {
  await closePool();
});

describe("getLatestProbeLotByProbeKey semantics", () => {
  it("prefers a confirmed lot over a newer unconfirmed one, per probe", async () => {
    const { rows } = await adminQuery(QUERY, [a.studioId]);
    const map = reduce(rows as never[]);
    expect(map["X"]).toBe("L2");
    expect(map["Y"]).toBe("L3");
  });

  it("excludes null probe_key, blank lots, and soft-deleted blocks", async () => {
    const { rows } = await adminQuery(QUERY, [a.studioId]);
    const map = reduce(rows as never[]);
    expect(map["X"]).not.toBe("");
    expect(map["Z"]).toBeUndefined();
    expect(Object.values(map)).not.toContain("L9");
  });

  it("never suggests across studios", async () => {
    const { rows } = await adminQuery(QUERY, [a.studioId]);
    const map = reduce(rows as never[]);
    expect(map["X"]).not.toBe("STUDIO_B_LOT");
    expect(Object.values(map)).not.toContain("STUDIO_B_LOT");
  });

  it("a studio with no prior probe lots yields an empty map", async () => {
    const empty = await seedStudio("probe-lot-empty");
    const { rows } = await adminQuery(QUERY, [empty.studioId]);
    expect(reduce(rows as never[])).toEqual({});
  });
});

const SUGG_QUERY = `
  select probe_key, probe_label, probe_lot_number, probe_lot_confirmed,
         probe_inventory_item_id, created_at
  from public.session_blocks
  where studio_id = $1
    and probe_lot_number is not null
    and deleted_at is null
  order by probe_lot_confirmed desc, created_at desc
`;

type SuggRow = {
  probe_key: string | null;
  probe_label: string | null;
  probe_lot_number: string | null;
  probe_lot_confirmed: boolean;
  probe_inventory_item_id: string | null;
  created_at: string;
};
type Sugg = {
  lot: string;
  confirmed: boolean;
  inventoryItemId: string | null;
  lastConfirmedInventoryItemId: string | null;
  lastCharted: string;
};

function normalizeLabel(label: string | null): string {
  return (label ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

function reduceSuggestions(rows: SuggRow[]): {
  byKey: Record<string, Sugg>;
  byLabel: Record<string, Sugg>;
} {
  const byKey: Record<string, Sugg> = {};
  const byLabel: Record<string, Sugg> = {};
  const seedFirst = (
    map: Record<string, Sugg>,
    slot: string,
    lot: string,
    confirmed: boolean,
    inventoryItemId: string | null,
  ) => {
    if (!(slot in map)) {
      map[slot] = { lot, confirmed, inventoryItemId, lastConfirmedInventoryItemId: null, lastCharted: "" };
    }
    if (confirmed && inventoryItemId != null && map[slot].lastConfirmedInventoryItemId == null) {
      map[slot].lastConfirmedInventoryItemId = inventoryItemId;
    }
  };
  const seedLastCharted = (
    map: Record<string, Sugg>,
    seenAt: Record<string, string>,
    slot: string,
    lot: string,
    createdAt: string,
  ) => {
    const previous = seenAt[slot];
    if (previous !== undefined && previous >= createdAt) return;
    seenAt[slot] = createdAt;
    map[slot].lastCharted = lot;
  };
  const lastChartedAtByKey: Record<string, string> = {};
  const lastChartedAtByLabel: Record<string, string> = {};
  for (const row of rows) {
    const lot = row.probe_lot_number?.trim();
    if (!lot) continue;
    const confirmed = row.probe_lot_confirmed === true;
    const inventoryItemId = row.probe_inventory_item_id ?? null;
    const createdAt = row.created_at ?? "";
    const key = row.probe_key?.trim();
    if (key) {
      seedFirst(byKey, key, lot, confirmed, inventoryItemId);
      seedLastCharted(byKey, lastChartedAtByKey, key, lot, createdAt);
    }
    const label = normalizeLabel(row.probe_label);
    if (label) {
      seedFirst(byLabel, label, lot, confirmed, inventoryItemId);
      seedLastCharted(byLabel, lastChartedAtByLabel, label, lot, createdAt);
    }
  }
  return { byKey, byLabel };
}

async function insertLabeledBlock(
  studio: SeededStudio,
  sessionId: string,
  opts: {
    probeKey: string | null;
    label?: string | null;
    lot: string;
    confirmed: boolean;
    createdAt: string;
    deleted?: boolean;
    inventoryItemId?: string | null;
  },
): Promise<void> {
  await adminQuery(
    `insert into public.session_blocks
       (id, studio_id, session_id, probe_key, probe_label, probe_lot_number, probe_lot_confirmed, probe_inventory_item_id, created_at, deleted_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      randomUUID(), studio.studioId, sessionId,
      opts.probeKey, opts.label ?? null, opts.lot, opts.confirmed,
      opts.inventoryItemId ?? null,
      opts.createdAt, opts.deleted ? opts.createdAt : null,
    ],
  );
}

async function seedSterileItem(
  studio: SeededStudio,
  opts: { probeKey?: string; lot?: string } = {},
): Promise<string> {
  const id = randomUUID();
  await adminQuery(
    `insert into public.record_keeping_sterile_items
       (id, studio_id, date_purchased, item_description, lot_number, probe_key)
     values ($1,$2,current_date,'Sterex probe',$3,$4)`,
    [id, studio.studioId, opts.lot ?? "KC", opts.probeKey ?? "K"],
  );
  return id;
}

describe("getProbeLotSuggestions semantics (byKey + byLabel, confirmed-aware)", () => {
  let c: SeededStudio;
  let cSession: string;
  let kInventoryId: string;
  beforeAll(async () => {
    c = await seedStudio("probe-sugg-c");
    cSession = (await seedSession(c)).sessionId;
    kInventoryId = await seedSterileItem(c);
    await insertLabeledBlock(c, cSession, { probeKey: "K", label: "L Brand · Gold · F2", lot: "KC", confirmed: true, createdAt: "2026-01-01T00:00:00Z", inventoryItemId: kInventoryId });
    await insertLabeledBlock(c, cSession, { probeKey: "K", label: "L Brand · Gold · F2", lot: "KU", confirmed: false, createdAt: "2026-06-01T00:00:00Z" });
    await insertLabeledBlock(c, cSession, { probeKey: "U", label: "Uprobe", lot: "UU", confirmed: false, createdAt: "2026-03-01T00:00:00Z" });
    await insertLabeledBlock(c, cSession, { probeKey: null, label: "  Sterex · Gold · Two-piece · F2 Short ", lot: "FREETEXTLOT", confirmed: false, createdAt: "2026-05-01T00:00:00Z" });
    const d = await seedStudio("probe-sugg-d");
    const dSession = (await seedSession(d)).sessionId;
    await insertLabeledBlock(d, dSession, { probeKey: "K", label: "L Brand · Gold · F2", lot: "D_LOT", confirmed: true, createdAt: "2026-07-01T00:00:00Z" });
  });

  it("byKey prefers confirmed over newer unconfirmed; keeps unconfirmed fallback", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [c.studioId]);
    const { byKey } = reduceSuggestions(rows as SuggRow[]);
    expect(byKey["K"]).toEqual({ lot: "KC", confirmed: true, inventoryItemId: kInventoryId, lastConfirmedInventoryItemId: kInventoryId, lastCharted: "KU" });
    expect(byKey["U"]).toEqual({ lot: "UU", confirmed: false, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "UU" });
  });

  it("(#4) surfaces the CONFIRMED lot's linked inventory id (the auto-fill source); the unconfirmed fallback carries no confirmed id", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [c.studioId]);
    const { byKey } = reduceSuggestions(rows as SuggRow[]);
    expect(byKey["K"].inventoryItemId).toBe(kInventoryId);
    expect(byKey["K"].confirmed).toBe(true);
    expect(byKey["U"].confirmed).toBe(false);
    expect(byKey["U"].inventoryItemId).toBeNull();
  });

  it("byLabel provides a normalized free-text fallback (probe_key null)", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [c.studioId]);
    const { byLabel } = reduceSuggestions(rows as SuggRow[]);
    expect(byLabel["sterex · gold · two-piece · f2 short"]).toEqual({ lot: "FREETEXTLOT", confirmed: false, inventoryItemId: null, lastConfirmedInventoryItemId: null, lastCharted: "FREETEXTLOT" });
  });

  it("never leaks another studio's lot into byKey/byLabel", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [c.studioId]);
    const { byKey, byLabel } = reduceSuggestions(rows as SuggRow[]);
    const all = [...Object.values(byKey), ...Object.values(byLabel)].map((v) => v.lot);
    expect(all).not.toContain("D_LOT");
  });
});

describe("last-confirmed LINKED selection (0155 issue #2)", () => {
  let s: SeededStudio;
  let sess: string;
  let other: SeededStudio;
  let linkedOlderId: string;
  let linkedNewerId: string;
  let crossStudioId: string;

  beforeAll(async () => {
    s = await seedStudio("lcl-main");
    sess = (await seedSession(s)).sessionId;
    other = await seedStudio("lcl-other");
    const otherSess = (await seedSession(other)).sessionId;

    linkedOlderId = await seedSterileItem(s, { probeKey: "P1", lot: "P1-LINKED" });
    await insertLabeledBlock(s, sess, { probeKey: "P1", lot: "P1-LINKED", confirmed: true, createdAt: "2026-01-01T00:00:00Z", inventoryItemId: linkedOlderId });
    await insertLabeledBlock(s, sess, { probeKey: "P1", lot: "P1-MANUAL-NEWER", confirmed: true, createdAt: "2026-06-01T00:00:00Z", inventoryItemId: null });

    const p2Older = await seedSterileItem(s, { probeKey: "P2", lot: "P2-OLD" });
    linkedNewerId = await seedSterileItem(s, { probeKey: "P2", lot: "P2-NEW" });
    await insertLabeledBlock(s, sess, { probeKey: "P2", lot: "P2-OLD", confirmed: true, createdAt: "2026-02-01T00:00:00Z", inventoryItemId: p2Older });
    await insertLabeledBlock(s, sess, { probeKey: "P2", lot: "P2-NEW", confirmed: false, createdAt: "2026-07-01T00:00:00Z", inventoryItemId: linkedNewerId });

    await insertLabeledBlock(s, sess, { probeKey: "P3", lot: "P3-MANUAL", confirmed: true, createdAt: "2026-03-01T00:00:00Z", inventoryItemId: null });

    await insertLabeledBlock(s, sess, { probeKey: null, label: "Legacy · Probe · Label", lot: "LEGACY-OLDER", confirmed: false, createdAt: "2026-02-01T00:00:00Z" });
    await insertLabeledBlock(s, sess, { probeKey: null, label: "Legacy · Probe · Label", lot: "LEGACY-NEWER", confirmed: false, createdAt: "2026-06-01T00:00:00Z" });

    const p4Deleted = await seedSterileItem(s, { probeKey: "P4", lot: "P4-DEL" });
    await insertLabeledBlock(s, sess, { probeKey: "P4", lot: "P4-DEL", confirmed: true, createdAt: "2026-04-01T00:00:00Z", inventoryItemId: p4Deleted, deleted: true });
    crossStudioId = await seedSterileItem(other, { probeKey: "P4", lot: "P4-OTHER" });
    await insertLabeledBlock(other, otherSess, { probeKey: "P4", lot: "P4-OTHER", confirmed: true, createdAt: "2026-05-01T00:00:00Z", inventoryItemId: crossStudioId });
  });

  it("newer confirmed MANUAL + older confirmed LINKED → the older linked id wins", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [s.studioId]);
    const { byKey } = reduceSuggestions(rows as SuggRow[]);
    expect(byKey["P1"].inventoryItemId).toBeNull();
    expect(byKey["P1"].confirmed).toBe(true);
    expect(byKey["P1"].lastConfirmedInventoryItemId).toBe(linkedOlderId);
  });

  it("newer UNCONFIRMED linked + older CONFIRMED linked → the older confirmed linked id wins", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [s.studioId]);
    const { byKey } = reduceSuggestions(rows as SuggRow[]);
    const p2Older = byKey["P2"].lastConfirmedInventoryItemId;
    expect(p2Older).not.toBeNull();
    expect(p2Older).not.toBe(linkedNewerId);
  });

  it("only confirmed MANUAL rows → no last-confirmed inventory id", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [s.studioId]);
    const { byKey } = reduceSuggestions(rows as SuggRow[]);
    expect(byKey["P3"].confirmed).toBe(true);
    expect(byKey["P3"].lastConfirmedInventoryItemId).toBeNull();
  });

  it("lastCharted is recency-ONLY: a newer UNCONFIRMED lot beats an older CONFIRMED one", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [s.studioId]);
    const { byKey } = reduceSuggestions(rows as SuggRow[]);
    expect(byKey["P2"].confirmed).toBe(true);
    expect(byKey["P2"].lastCharted).toBe("P2-NEW");
    expect(byKey["P2"].lot).toBe("P2-OLD");
    expect(byKey["P2"].lastCharted).not.toBe(byKey["P2"].lot);
  });

  it("lastCharted tracks byLabel independently (legacy rows with no probe_key)", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [s.studioId]);
    const { byLabel } = reduceSuggestions(rows as SuggRow[]);
    const label = normalizeLabel("Legacy · Probe · Label");
    expect(byLabel[label].lastCharted).toBe("LEGACY-NEWER");
  });

  it("deleted rows never contribute, and cross-studio linked ids never leak", async () => {
    const { rows } = await adminQuery(SUGG_QUERY, [s.studioId]);
    const { byKey } = reduceSuggestions(rows as SuggRow[]);
    expect(byKey["P4"]).toBeUndefined();
    const allLast = Object.values(byKey).map((v) => v.lastConfirmedInventoryItemId);
    expect(allLast).not.toContain(crossStudioId);
  });
});
