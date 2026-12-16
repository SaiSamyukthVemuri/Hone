import { describe, expect, it, vi } from "vitest";
import { tzOffsetMinutes } from "@/lib/booking/tz";
// @ts-expect-error - standalone Node executable
import { INVENTORY_SQL, SAMPLE_SQL, parseArgs, verifyTimezoneParity } from "../../scripts/verify-tz-tier-parity.mjs";

type Window = { zone: string; start_at: number; end_at: number };
type Run = { zone: string; start_at: number; at: number; seconds: number; samples: number };
const settings = { startAt: Date.parse("2026-03-08T00:00:00Z") / 1000, days: 1 };
const defaultOffset = (zone: string, at: number) => tzOffsetMinutes(new Date(at * 1000), zone) * 60;

function database({
  persisted = [] as string[],
  recognized = ["UTC", "America/Toronto", "US/Eastern"],
  offset = defaultOffset,
  reply = (rows: Run[]) => rows,
} = {}) {
  const query = async (sql: string, params?: [string, number]) => {
    if (sql === INVENTORY_SQL) return [{ server_version: "17.6", persisted, recognized }];
    expect(sql).toBe(SAMPLE_SQL);
    const [json, step] = params!;
    const windows = JSON.parse(json) as Window[];
    const rows: Run[] = [];
    for (const window of windows) {
      let prior;
      for (let at = window.start_at; at <= window.end_at; at += step) {
        const seconds = offset(window.zone, at);
        if (seconds !== prior) rows.push({
          zone: window.zone, start_at: window.start_at, at, seconds, samples: (window.end_at - window.start_at) / step + 1,
        });
        prior = seconds;
      }
    }
    return reply(rows);
  };
  return query;
}

describe("timezone parity CLI selection", () => {
  it("requires an explicit target and bounds the UTC sampling dates", () => {
    expect(() => parseArgs([])).toThrow("--db-url-env");
    for (const value of ["0", "-1", "Infinity", "999999"]) {
      expect(() => parseArgs(["--db-url-env", "--days", value])).toThrow("--days");
    }
    expect(() => parseArgs(["--db-url-env", "--from", "2026-02-29"])).toThrow("valid UTC date");
    expect(parseArgs(["--db-url-env", "--from", "2026-03-08", "--days", "1"])).toEqual(settings);
  });
});

describe("timezone parity verification", () => {
  it("fails closed if the runtime supplies no canonical timezone inventory", async () => {
    const zones = vi.spyOn(Intl, "supportedValuesOf").mockReturnValueOnce([]);
    try {
      await expect(verifyTimezoneParity(database(), settings)).rejects.toThrow("no supported timezone names");
    } finally {
      zones.mockRestore();
    }
  });

  it("covers the canonical list, UTC and each exact persisted alias", async () => {
    const result = await verifyTimezoneParity(database({ persisted: ["US/Eastern"] }), settings, ["America/Toronto"]);
    expect(result).toMatchObject({ ok: true, zones: 3, comparedZones: 3, aliases: ["US/Eastern"], regularCount: 12,
      transitionWindows: 2, boundaryCount: 722, mismatches: [] });
  });

  it("finds a one-hour boundary mistake even when every coarse UTC sample agrees", async () => {
    const shiftAt = Date.parse("2026-03-08T08:00:00Z") / 1000;
    const offset = (zone: string, at: number) =>
      defaultOffset(zone, zone === "America/Toronto" && at < shiftAt ? at - 3600 : at);
    const result = await verifyTimezoneParity(database({ offset }), settings, ["America/Toronto"]);
    expect(result.ok).toBe(false);
    expect(result.mismatches).toEqual([{ zone: "America/Toronto", regular: 0, boundary: 60,
      first: { instant: "2026-03-08T07:00:00.000Z", appOffsetSeconds: -14_400, dbOffsetSeconds: -18_000 } }]);
  });

  it("samples boundaries discovered only by PostgreSQL", async () => {
    const change = settings.startAt + 2 * 3600;
    const result = await verifyTimezoneParity(database({ offset: (_zone, at) => at >= change ? 3600 : 0 }), settings, []);
    expect(result).toMatchObject({ ok: false, transitionWindows: 1, mismatches: [{
      zone: "UTC", regular: 3, boundary: 240, first: { instant: "2026-03-08T02:00:00.000Z", appOffsetSeconds: 0, dbOffsetSeconds: 3600 },
    }] });
  });

  it("fails closed on unrecognized persisted values instead of dropping those studios", async () => {
    const result = await verifyTimezoneParity(database({
      persisted: ["US/Eastern", "Unsupported/Zone"], recognized: ["UTC", "America/Toronto"],
    }), settings, ["America/Toronto"]);
    expect(result).toMatchObject({ ok: false, comparedZones: 2, aliases: ["US/Eastern", "Unsupported/Zone"],
      unsupportedByApp: ["Unsupported/Zone"], unsupportedByDatabase: ["US/Eastern", "Unsupported/Zone"] });
  });

  it.each([
    ["empty results", () => []],
    ["missing window", (rows: Run[]) => rows.filter((row) => row.zone !== "UTC")],
    ["duplicate offset run", (rows: Run[]) => [rows[0], ...rows]],
    ["wrong sample count", (rows: Run[]) => rows.map((row) => ({ ...row, samples: row.samples - 1 }))],
    ["wrong first timestamp", (rows: Run[]) => rows.map((row) => ({ ...row, at: row.at + 60 }))],
  ] as const)("does not report parity with %s", async (_label, reply) => {
    await expect(verifyTimezoneParity(database({ reply }), settings, ["America/Toronto"])).rejects.toThrow("Database");
  });
});
