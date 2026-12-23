import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
type Answer = { data: unknown; error: unknown };
const db = vi.hoisted(() => ({ calls: [] as string[], answers: {} as Record<string, unknown> }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "is", "neq", "not", "or", "order", "limit"]) {
        chain[m] = (...a: unknown[]) => {
          db.calls.push(`${table}.${m}:${a.map((x) => (typeof x === "object" && x ? JSON.stringify(x) : String(x))).join(",")}`);
          return chain;
        };
      }
      chain.then = (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => {
        const a = db.answers[table];
        return (a instanceof Error ? Promise.reject(a) : Promise.resolve(a)).then(ok, no);
      };
      return chain;
    },
  }),
}));
import { readMostlyOnXcell, readXcellStanding, XCELL_ONLY_PROGRAMMES } from "@/lib/machines/xcell-standing";
import { selectableApilusModalities } from "@/lib/machines/apilus-modality-options";
const PUR = "dectro-apilus:xcell-pur";
const XCELL = "dectro-apilus:xcell";
const SENIOR = "dectro-apilus:senior-3g";
let visit = 0;
const areas = (n: number, machine: string | null) => Array.from({ length: n }, () => ({ id: `b${++visit}`, session_id: `s${visit}`, machine_profile_id: machine }));
const found = (data: unknown[]): Answer => ({ data, error: null });
const none = found([]);
const failed: Answer = { data: null, error: { code: "57014" } };
const read = (saved: Answer | Error, retired: Answer | Error, besideOthers = false) => {
  db.answers = { session_blocks: saved, studio_machines: retired };
  return readXcellStanding("s1", besideOthers);
};
beforeEach(() => { db.calls.length = 0; });
describe("readXcellStanding (a studio with no live xCell unit)", () => {
  it("nothing else registered: one saved xCell area is use; nothing saved is nothing", async () => {
    expect(await read(found(areas(1, XCELL)), none)).toBe("used");
    expect(await read(none, none)).toBe("none");
    expect(db.calls).toContain("session_blocks.limit:1");
  });
  it("beside another machine: more than half of the latest areas, from at least five visits", async () => {
    const beside = (saved: unknown[]) => read(found(saved), none, true);
    expect(await beside(areas(4, XCELL)), "four visits").toBe("none");
    expect(await beside(areas(5, XCELL)), "five visits").toBe("used");
    expect(await beside([...areas(2, XCELL), ...areas(2, PUR), ...areas(1, null)]), "a Pur, or a programme only the xCell has, is an xCell area").toBe("used");
    expect(await beside(areas(9, XCELL).map((a) => ({ ...a, session_id: "one" }))), "one visit").toBe("none");
    expect(await beside([...areas(10, XCELL), ...areas(10, SENIOR)]), "exactly half").toBe("none");
    expect(await beside([...areas(11, XCELL), ...areas(9, SENIOR)]), "more than half").toBe("used");
  });
  it("beside another machine it looks at the latest twenty areas that name a machine", async () => {
    await read(none, none, true);
    expect(db.calls).toContain(`session_blocks.or:machine_profile_id.not.is.null,apilus_modality.in.(${XCELL_ONLY_PROGRAMMES.join(",")})`);
    expect(db.calls).toContain('session_blocks.order:created_at,{"ascending":false}');
    expect(db.calls).toContain("session_blocks.limit:20");
  });
  it("a retired xCell Pur unit means the studio removed it, whatever it charted before", async () => {
    for (const besideOthers of [true, false]) for (const saved of [none, found(areas(9, XCELL)), failed]) {
      expect(await read(saved, found([{ machine_profile_id: PUR }]), besideOthers)).toBe("removed");
    }
  });
  it("a studio that retired its only other machine has an xCell only if it ever charted on one", async () => {
    const senior = found([{ machine_profile_id: SENIOR }]);
    expect(await read(none, senior)).toBe("removed");
    expect(await read(found(areas(1, XCELL)), senior)).toBe("used");
    expect(await read(none, senior, true), "beside another live machine it changes nothing").toBe("none");
  });
  it("a failed read is never a yes or a no; the history matters only beside other machines, live or retired", async () => {
    for (const besideOthers of [true, false]) {
      expect(await read(none, failed, besideOthers)).toBe("unknown");
      expect(await read(new Error("network"), none, besideOthers)).toBe("unknown");
    }
    expect(await read(failed, none, true)).toBe("unknown");
    expect(await read(failed, found([{ machine_profile_id: SENIOR }]))).toBe("unknown");
    expect(await read(failed, none)).toBe("none");
  });
  it("only this studio's live records count, and only those that name an xCell or one of its own programmes", async () => {
    await read(none, none);
    expect(db.calls).toContain("session_blocks.eq:studio_id,s1");
    expect(db.calls).toContain("studio_machines.eq:studio_id,s1");
    expect(db.calls).toContain(`session_blocks.or:machine_profile_id.in.(${XCELL},${PUR}),apilus_modality.in.(${XCELL_ONLY_PROGRAMMES.join(",")})`);
    expect(db.calls).toContain("session_blocks.is:deleted_at,null");
    expect(db.calls).toContain("session_blocks.is:sessions.deleted_at,null");
    expect(db.calls).toContain("session_blocks.neq:sessions.record_status,void");
    expect(db.calls).toContain("studio_machines.eq:is_unspecified,false");
    expect(db.calls).toContain("studio_machines.not:retired_at,is,null");
    expect(db.calls.join(" ")).not.toMatch(/session_blocks\.\w+:mode/);
  });
  it("no programme that a Senior or Junior also has is a sign of an xCell", () => {
    const xcell = [...selectableApilusModalities("thermo", "Apilus xCell Pur", null), ...selectableApilusModalities("blend", "Apilus xCell Pur", null)];
    const others = ["Apilus Senior 3G", "Apilus Junior 3G"].flatMap((m) => ["thermo", "blend"].flatMap((mode) => selectableApilusModalities(mode, m, null)));
    expect([...XCELL_ONLY_PROGRAMMES].sort()).toEqual(xcell.filter((p) => !others.includes(p)).sort());
  });
});

describe("readMostlyOnXcell (a studio with a live xCell unit beside another machine)", () => {
  const mostly = (saved: Answer | Error) => { db.answers = { session_blocks: saved }; return readMostlyOnXcell("s1"); };
  it("is the same measure: more than half of the latest twenty areas, from at least five visits", async () => {
    expect(await mostly(none)).toBe(false);
    expect(await mostly(found(areas(4, PUR)))).toBe(false);
    expect(await mostly(found(areas(5, PUR)))).toBe(true);
    expect(await mostly(found([...areas(10, PUR), ...areas(10, SENIOR)]))).toBe(false);
    expect(await mostly(found([...areas(11, PUR), ...areas(9, SENIOR)]))).toBe(true);
    expect(db.calls).toContain("session_blocks.limit:20");
    expect(db.calls).toContain("session_blocks.eq:studio_id,s1");
  });
  it("does not look at retired units, so a studio that replaced its xCell is not held back", async () => {
    await mostly(found(areas(9, PUR)));
    expect(db.calls.some((c) => c.startsWith("studio_machines"))).toBe(false);
  });
  it("a failed read is a no, so the practitioner is asked", async () => {
    expect(await mostly(failed)).toBe(false);
    expect(await mostly(new Error("network"))).toBe(false);
  });
});
