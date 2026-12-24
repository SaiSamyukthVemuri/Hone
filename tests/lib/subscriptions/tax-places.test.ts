import { describe, expect, it } from "vitest";
import { isIn, kindsOf, TAX_PLACES, taxPlace } from "@/lib/subscriptions/tax-places";

describe("the places Hone can collect in", () => {
  it("GST and HST is one entry for all of Canada; only the four provinces with their own tax stand apart", () => {
    const canada = TAX_PLACES.filter((place) => place.country === "CA");
    expect(canada.map((place) => [place.region, place.tax])).toEqual([[null, "GST and HST"], ["BC", "PST"], ["MB", "RST"], ["QC", "QST"], ["SK", "PST"]]);
    expect(canada.flatMap(kindsOf)).toEqual(["standard", "simplified"]);
    expect(isIn(taxPlace("CA")!, { country: "CA", state: "ON" })).toBe(true);
    expect(isIn(taxPlace("CA")!, { country: "US", state: "CA" })).toBe(false);
    expect(isIn(taxPlace("US-CA")!, { country: "CA", state: "CA" })).toBe(false);
    expect(isIn(taxPlace("CA-SK")!, { country: "CA", state: "ON" })).toBe(false);
  });

  it("has every state Stripe takes, once, with a real time zone, and holds no rate", () => {
    const states = TAX_PLACES.filter((place) => place.country === "US").map((place) => place.region);
    expect(states).toHaveLength(47);
    expect(states.filter((state) => ["OR", "MT", "NH", "DE"].includes(state!))).toEqual([]);
    expect(new Set(TAX_PLACES.map((place) => place.key)).size).toBe(TAX_PLACES.length);
    for (const place of TAX_PLACES) {
      expect(() => new Intl.DateTimeFormat("en", { timeZone: place.zone })).not.toThrow();
      expect(Object.values(place).some((value) => typeof value === "number")).toBe(false);
    }
    expect(taxPlace("US-OR")).toBeNull();
  });
});
