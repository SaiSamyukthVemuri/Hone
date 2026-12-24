import { describe, expect, it } from "vitest";
import { TODAY_PLACE_KEY, forgetTodayPlace, readTodayPlace, saveTodayPlace, todayPlaceKey, type TodayPlace } from "@/lib/dashboard/today-place";

function memory(): Storage {
  const held = new Map<string, string>();
  return {
    getItem: (k: string) => held.get(k) ?? null, setItem: (k: string, v: string) => void held.set(k, v), removeItem: (k: string) => void held.delete(k),
    clear: () => held.clear(), key: () => null, get length() { return held.size; },
  };
}
const KEY = todayPlaceKey({ studioId: "s1", practitionerId: "p1", day: "2026-11-02", scope: "mine" });
const place = (over: Partial<TodayPlace> = {}): TodayPlace => ({
  key: KEY, throughRow: true, row: "a7", offset: -12, pageTop: 120, open: ["a7"], ...over,
});

describe("the place in today's list", () => {
  it("is given back until it is forgotten", () => {
    const store = memory();
    saveTodayPlace(store, place());
    expect(readTodayPlace(store, KEY, false)).toEqual(place());
    forgetTodayPlace(store);
    expect(store.getItem(TODAY_PLACE_KEY)).toBeNull();
    expect(readTodayPlace(store, KEY, true)).toBeNull();
  });
  it("belongs to one studio, person, day and scope, and nobody else reads it", () => {
    for (const other of [{ studioId: "s2" }, { practitionerId: "p2" }, { day: "2026-11-03" }, { scope: "everyone" }]) {
      const store = memory();
      saveTodayPlace(store, place());
      expect(readTodayPlace(store, todayPlaceKey({ studioId: "s1", practitionerId: "p1", day: "2026-11-02", scope: "mine", ...other }), true)).toBeNull();
    }
  });
  it("left another way than through a row, it is used only after going back or reloading", () => {
    const store = memory();
    saveTodayPlace(store, place({ throughRow: false }));
    expect(readTodayPlace(store, KEY, false)).toBeNull();
    saveTodayPlace(store, place({ throughRow: false }));
    expect(readTodayPlace(store, KEY, true)?.row).toBe("a7");
  });
  it("keeps deliberate closures separate from visits waiting to start", () => {
    const store = memory();
    const saved = place({ open: ["a7"], closed: ["b1"] });
    saveTodayPlace(store, saved);
    expect(readTodayPlace(store, KEY, true)).toEqual(saved);
    store.setItem(TODAY_PLACE_KEY, JSON.stringify({ ...saved, closed: [false] }));
    expect(readTodayPlace(store, KEY, true)).toBeNull();
  });
  it("a damaged or refused store opens the list normally", () => {
    const store = memory();
    for (const bad of ["{", "null", "{}", JSON.stringify({ ...place(), offset: "12" }), JSON.stringify({ ...place(), open: [1] })]) {
      store.setItem(TODAY_PLACE_KEY, bad);
      expect(readTodayPlace(store, KEY, true), bad).toBeNull();
    }
    const refuses = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(() => saveTodayPlace(refuses, place())).not.toThrow();
    expect(readTodayPlace(refuses, KEY, true)).toBeNull();
    expect(() => forgetTodayPlace(refuses)).not.toThrow();
  });
});
