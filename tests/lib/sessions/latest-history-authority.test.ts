import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  compareChartedRecency,
  orderByRecency,
  pickNewestChartedSession,
  type ChartedBlockRow,
} from "@/lib/sessions/charted-session";
import {
  pickLastTreatment,
  pickPreClientWatchPlanSource,
} from "@/lib/sessions/clinical-summary";
import { buildTreatmentIntelligence } from "@/lib/sessions/treatment-intelligence";

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

type Row = {
  id: string;
  started_at: string;
  record_status: string | null;
  deleted_at?: string | null;
  created_at?: string;
  next_session_note?: string | null;
  electrolysis_entries: ReadonlyArray<{ deleted_at?: string | null }>;
  laser_entries: ReadonlyArray<{ deleted_at?: string | null }>;
};

function row(id: string, started_at: string, extra: Partial<Row> = {}): Row {
  return {
    id,
    started_at,
    record_status: "draft",
    deleted_at: null,
    electrolysis_entries: [],
    laser_entries: [],
    ...extra,
  };
}

const CHARTED = [{ deleted_at: null }];
const blocks = (o: Record<string, ReadonlyArray<ChartedBlockRow>>) =>
  new Map(Object.entries(o));

function permutations<T>(xs: readonly T[]): T[][] {
  if (xs.length <= 1) return [[...xs]];
  const out: T[][] = [];
  xs.forEach((x, i) => {
    const rest = [...xs.slice(0, i), ...xs.slice(i + 1)];
    for (const p of permutations(rest)) out.push([x, ...p]);
  });
  return out;
}

function answersAcrossOrders<T extends { id: string }>(
  rows: readonly T[],
  pick: (rows: readonly T[]) => T | null,
): Set<string | null> {
  return new Set(permutations(rows).map((p) => pick(p)?.id ?? null));
}

describe("A — the newer clinical occurrence wins", () => {
  it("picks the session with the greater started_at, from any input order", () => {
    const rows = [
      row("s-old", "2026-01-10T10:00:00Z"),
      row("s-new", "2026-03-10T10:00:00Z"),
      row("s-mid", "2026-02-10T10:00:00Z"),
    ];
    const map = blocks({ "s-old": CHARTED, "s-new": CHARTED, "s-mid": CHARTED });

    expect(answersAcrossOrders(rows, (r) => pickLastTreatment(r, map))).toEqual(
      new Set(["s-new"]),
    );
    expect(
      answersAcrossOrders(rows, (r) => pickNewestChartedSession(r, map)),
    ).toEqual(new Set(["s-new"]));
  });

  it("an UNCHARTED newer session still cannot hide a charted older one", () => {
    const rows = [
      row("empty-newer", "2026-03-10T10:00:00Z"),
      row("charted-older", "2026-01-10T10:00:00Z"),
    ];
    const map = blocks({ "charted-older": CHARTED });
    expect(answersAcrossOrders(rows, (r) => pickLastTreatment(r, map))).toEqual(
      new Set(["charted-older"]),
    );
  });
});

describe("B — a backfilled row's creation time cannot steal latest", () => {
  it("a row entered TODAY describing a 2019 treatment does not win", () => {
    const rows = [
      row("s-real", "2026-03-01T10:00:00Z", {
        created_at: "2026-03-01T10:05:00Z",
      }),
      row("s-backfill", "2019-06-02T10:00:00Z", {
        created_at: "2026-08-20T09:00:00Z",
      }),
    ];
    const map = blocks({ "s-real": CHARTED, "s-backfill": CHARTED });

    expect(answersAcrossOrders(rows, (r) => pickLastTreatment(r, map))).toEqual(
      new Set(["s-real"]),
    );
    expect(
      answersAcrossOrders(rows, (r) => pickNewestChartedSession(r, map)),
    ).toEqual(new Set(["s-real"]));
  });

  it("no recency selector reads created_at at all", () => {
    const summary = read("lib/sessions/clinical-summary.ts");
    const charted = read("lib/sessions/charted-session.ts");
    const pick = summary.slice(
      summary.indexOf("export function pickLastTreatment"),
      summary.indexOf("export type WatchPlanCandidate"),
    );
    expect(pick).not.toMatch(/created_at/);
    const cmp = charted.slice(
      charted.indexOf("export function compareChartedRecency"),
      charted.indexOf("export function orderByRecency"),
    );
    expect(cmp).not.toMatch(/created_at/);
    expect(cmp).toMatch(/started_at/);
  });
});

describe("C — an exact started_at tie resolves deterministically", () => {
  const TIED = "2026-03-04T10:00:00.000Z";

  it("both selectors pick the same single winner across every input order", () => {
    const rows = [
      row("1111", TIED),
      row("9999", TIED),
      row("5555", TIED),
    ];
    const map = blocks({ "1111": CHARTED, "9999": CHARTED, "5555": CHARTED });

    const a = answersAcrossOrders(rows, (r) => pickLastTreatment(r, map));
    const b = answersAcrossOrders(rows, (r) => pickNewestChartedSession(r, map));
    expect(a).toEqual(new Set(["9999"]));
    expect(b).toEqual(new Set(["9999"]));
  });

  it("the comparator is a strict total order (antisymmetric and transitive)", () => {
    const rows = [
      row("aaaa", "2026-03-04T10:00:00Z"),
      row("mmmm", "2026-03-04T10:00:00Z"),
      row("zzzz", "2026-01-04T10:00:00Z"),
      row("kkkk", "bad-timestamp"),
    ];

    for (const x of rows) expect(compareChartedRecency(x, x) === 0).toBe(true);

    for (const x of rows) {
      for (const y of rows) {
        const xy = compareChartedRecency(x, y);
        const yx = compareChartedRecency(y, x);
        if (xy === 0) expect(yx === 0).toBe(true);
        else expect(xy > 0).toBe(yx < 0);
      }
    }

    for (const x of rows) {
      for (const y of rows) {
        for (const z of rows) {
          if (
            compareChartedRecency(x, y) <= 0 &&
            compareChartedRecency(y, z) <= 0
          ) {
            expect(compareChartedRecency(x, z) <= 0).toBe(true);
          }
        }
      }
    }
  });

  it("the tie-break matches the rule migration 0157 already uses in SQL", () => {
    const sql = read("supabase/migrations/0157_whole_session_copy_setup.sql");
    expect(sql).toMatch(/order by ps\.started_at desc, ps\.id desc/);
  });

  it("an unparseable started_at still yields one deterministic answer", () => {
    const rows = [
      row("aaaa", "not-a-timestamp"),
      row("zzzz", "also-not-a-timestamp"),
    ];
    const map = blocks({ "aaaa": CHARTED, "zzzz": CHARTED });
    expect(answersAcrossOrders(rows, (r) => pickLastTreatment(r, map)).size).toBe(
      1,
    );
  });

  it("a dated row outranks an undated one regardless of order", () => {
    const rows = [
      row("dated", "2020-01-01T10:00:00Z"),
      row("undated", "garbage"),
    ];
    expect(orderByRecency(rows)[0].id).toBe("dated");
    expect(orderByRecency([...rows].reverse())[0].id).toBe("dated");
  });
});

describe("D — SQL-rule and JS selectors agree on one winner", () => {
  const cases: Array<[string, Row[], Record<string, ReadonlyArray<ChartedBlockRow>>]> = [
    [
      "distinct occurrence times",
      [row("a", "2026-01-01T10:00:00Z"), row("b", "2026-05-01T10:00:00Z")],
      { a: CHARTED, b: CHARTED },
    ],
    [
      "exact tie",
      [row("1111", "2026-05-01T10:00:00Z"), row("9999", "2026-05-01T10:00:00Z")],
      { "1111": CHARTED, "9999": CHARTED },
    ],
    [
      "newer row is uncharted",
      [row("newer", "2026-05-01T10:00:00Z"), row("older", "2026-01-01T10:00:00Z")],
      { older: CHARTED },
    ],
    [
      "legacy laser row with entries but no blocks",
      [
        row("newer", "2026-05-01T10:00:00Z"),
        row("laser", "2026-01-01T10:00:00Z", { laser_entries: CHARTED }),
      ],
      {},
    ],
  ];

  it.each(cases)("%s — same winner from every input order", (_n, rows, bl) => {
    const map = blocks(bl);
    const a = answersAcrossOrders(rows, (r) => pickLastTreatment(r, map));
    const b = answersAcrossOrders(rows, (r) => pickNewestChartedSession(r, map));
    expect(a.size).toBe(1);
    expect(b.size).toBe(1);
    expect([...a][0]).toBe([...b][0]);
  });

  it("the watch/plan source resolves its ties the same way", () => {
    const TIED = "2026-04-01T09:00:00Z";
    const rows = [
      row("1111", TIED, { next_session_note: "plan one" }),
      row("9999", TIED, { next_session_note: "plan two" }),
    ];
    expect(
      answersAcrossOrders(rows, (r) =>
        pickPreClientWatchPlanSource(r, new Map()),
      ),
    ).toEqual(new Set(["9999"]));
  });
});

describe("E — the controls are not vacuous", () => {
  it("the RETIRED trust-the-caller rule fails control C on the same fixture", () => {
    const retired = <T extends { id: string }>(
      rows: readonly T[],
      map: ReadonlyMap<string, ReadonlyArray<unknown>>,
    ) => rows.find((s) => (map.get(s.id)?.length ?? 0) > 0) ?? null;

    const TIED = "2026-03-04T10:00:00.000Z";
    const rows = [row("1111", TIED), row("9999", TIED)];
    const map = blocks({ "1111": CHARTED, "9999": CHARTED });

    expect(answersAcrossOrders(rows, (r) => retired(r, map)).size).toBe(2);
    expect(answersAcrossOrders(rows, (r) => pickLastTreatment(r, map)).size).toBe(
      1,
    );
  });

  it("the RETIRED area comparator reverses on equal dates; the shipped one does not", () => {
    const retired = (x: { lastTreated: string }, y: { lastTreated: string }) =>
      x.lastTreated < y.lastTreated ? 1 : -1;
    const same = ["A", "B", "C"].map((name) => ({ name, lastTreated: "2026-03-04" }));
    const forward = [...same].sort(retired).map((a) => a.name);
    const backward = [...same].reverse().sort(retired).map((a) => a.name);
    expect(forward).not.toEqual(backward);
  });

  it.each([
    ["Chin", "Upper lip", "Sideburns"],
    ["é", "e\u0301"],
  ])("`Latest setup` is stable across block orders for %j", (...areaNames) => {
    const sessions = [
      {
        id: "s1",
        started_at: "2026-03-04T10:00:00Z",
        record_status: "draft",
        electrolysis_entries: [],
        laser_entries: [],
      },
    ];
    const block = (area: string) => ({
      session_id: "s1",
      primary_area: area,
      block_name: null,
      mode: "thermo",
      apilus_modality: null,
      energy_level: 14,
      machine_frequency: "27.12 MHz",
      probe_label: "Ballet F3",
      minutes_performed: 10,
      tolerance_rating: 3,
      reaction_type: null,
      caution_for_next_session: false,
      caution_note: null,
      entry_hairs: [] as ReadonlyArray<number | null>,
    });
    const rows = areaNames.map(block);

    const names = new Set(
      permutations(rows).map(
        (p) =>
          buildTreatmentIntelligence({
            sessionsNewestFirst: sessions,
            blocks: p,
          }).areas[0]?.name ?? null,
      ),
    );
    expect(names.size).toBe(1);
  });
});

describe("F — CLIN-BEFORE-TODAY-F2 fail-closed behaviour is unchanged", () => {
  const PREVIEWS = read("lib/dashboard/before-today-previews.ts");

  it("this change touches no read outcome: the F2 wrapper is intact", () => {
    expect(PREVIEWS).toMatch(/type ReadOutcome = \{ rows: unknown\[\]; failed: boolean \}/);
    expect(PREVIEWS).toMatch(/const NOT_ISSUED: ReadOutcome/);
    expect(PREVIEWS).toMatch(/async function readRows\(/);
    expect(PREVIEWS).toMatch(/return \{ rows: \[\], failed: true \}/);
  });

  it("clinicalUnavailable and clientRecordUnavailable keep their definitions", () => {
    expect(PREVIEWS).toMatch(
      /const clinicalUnavailable =\s*\n?\s*sessionsRead\.failed \|\| blocksRead\.failed \|\| areasFailed;/,
    );
    expect(PREVIEWS).toMatch(
      /const clientRecordUnavailable = clientsRead\.failed;/,
    );
  });

  it("`unavailable` is still decided BEFORE `hasHistory`", () => {
    const compact = PREVIEWS.slice(
      PREVIEWS.indexOf("export function compactBeforeToday"),
      PREVIEWS.indexOf("type SessionRow"),
    );
    expect(compact.indexOf("if (briefing.unavailable)")).toBeGreaterThan(-1);
    expect(compact.indexOf("if (briefing.unavailable)")).toBeLessThan(
      compact.indexOf("if (!briefing.hasHistory)"),
    );
  });

  it("a failed read is still not an empty history: selection never sees those rows", () => {
    expect(pickLastTreatment([], new Map())).toBeNull();
    expect(pickNewestChartedSession([], new Map())).toBeNull();
  });
});

describe("G — HON-10 row 1: a void session is never the last treatment", () => {
  const rows = [
    row("void-newest", "2026-03-10T10:00:00Z", { record_status: "void" }),
    row("live-older", "2026-01-10T10:00:00Z"),
  ];
  const map = blocks({ "void-newest": CHARTED, "live-older": CHARTED });

  it("both selectors skip the void session, from any input order", () => {
    expect(answersAcrossOrders(rows, (r) => pickLastTreatment(r, map))).toEqual(
      new Set(["live-older"]),
    );
    expect(
      answersAcrossOrders(rows, (r) => pickNewestChartedSession(r, map)),
    ).toEqual(new Set(["live-older"]));
  });

  it("control: the pre-row-1 rule (no void check) names the void session", () => {
    const unfiltered = <T extends Row>(xs: ReadonlyArray<T>) =>
      orderByRecency(xs).find(
        (s) =>
          (map.get(s.id)?.length ?? 0) > 0 ||
          s.electrolysis_entries.length > 0 ||
          s.laser_entries.length > 0,
      ) ?? null;
    expect(unfiltered(rows)?.id).toBe("void-newest");
  });

  it("only void sessions → no last treatment; a null status is not void", () => {
    expect(pickLastTreatment([rows[0]], map)).toBeNull();
    const legacy = row("legacy-null", "2026-02-10T10:00:00Z", { record_status: null });
    expect(
      pickLastTreatment([...rows, legacy], blocks({ "legacy-null": CHARTED }))?.id,
    ).toBe("legacy-null");
  });

  it("finalized is a real treatment (only void is excluded)", () => {
    const fin = row("finalized", "2026-04-10T10:00:00Z", { record_status: "finalized" });
    expect(
      pickLastTreatment([...rows, fin], blocks({ ...Object.fromEntries(map), finalized: CHARTED }))?.id,
    ).toBe("finalized");
  });

  it("both callers select record_status, so the filter is never fed undefined", () => {
    expect(read("lib/dashboard/before-today-previews.ts")).toMatch(
      /"id, client_id, started_at, record_status, /,
    );
    expect(read("lib/supabase/queries.ts")).toMatch(
      /from\("sessions"\)\s*\.select\("\*, electrolysis_entries\(\*\), laser_entries\(\*\)"\)/,
    );
  });
});

describe("H — sub-millisecond precision is honoured (Codex 4307093242)", () => {
  const rows = [
    row("z-older", "2026-03-10T10:00:00.123456+00:00"),
    row("a-newer", "2026-03-10T10:00:00.123457+00:00"),
  ];
  const map = blocks({ "z-older": CHARTED, "a-newer": CHARTED });

  it("both selectors pick the microsecond-newer session, from any input order", () => {
    expect(answersAcrossOrders(rows, (r) => pickLastTreatment(r, map))).toEqual(
      new Set(["a-newer"]),
    );
    expect(
      answersAcrossOrders(rows, (r) => pickNewestChartedSession(r, map)),
    ).toEqual(new Set(["a-newer"]));
  });

  it("control: compared at millisecond precision they tie, and the id would pick the older", () => {
    expect(Date.parse(rows[0].started_at)).toBe(Date.parse(rows[1].started_at));
    expect(rows[0].id > rows[1].id).toBe(true);
  });

  it("offsets, missing fractions and short fractions compare exactly", () => {
    const cmp = (x: string, y: string) =>
      Math.sign(compareChartedRecency({ id: "a", started_at: x }, { id: "a", started_at: y }));
    expect(cmp("2026-03-10T10:00:00.5+00:00", "2026-03-10T05:00:00.500000-05:00")).toBe(0);
    expect(cmp("2026-03-10T10:00:00Z", "2026-03-10T10:00:00.000001Z")).toBe(1);
    expect(cmp("2026-03-10T10:00:00.002000Z", "2026-03-10T10:00:00.001999Z")).toBe(-1);
  });
});
