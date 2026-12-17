import { describe, expect, it } from "vitest";
import {
  isSameDisinfectantLine,
  previousBatchOffers,
  type OpenDisinfectantBatch,
} from "@/lib/record-keeping/disinfectant-batch-line";

const batch = (over: Partial<OpenDisinfectantBatch> = {}): OpenDisinfectantBatch => ({
  id: "b1",
  disinfectant_name: "Synthetic Spray",
  concentration: "1:10",
  date_prepared: "2026-12-01",
  date_discarded: null,
  ...over,
});

describe("HON-304 same disinfectant line", () => {
  it("matches the same disinfectant and concentration regardless of case and spacing", () => {
    expect(
      isSameDisinfectantLine(
        { disinfectant_name: "  synthetic   SPRAY ", concentration: " 1:10" },
        { disinfectant_name: "Synthetic Spray", concentration: "1:10" },
      ),
    ).toBe(true);
  });

  it("never matches a different disinfectant", () => {
    expect(
      isSameDisinfectantLine(
        { disinfectant_name: "Synthetic Wipe", concentration: "1:10" },
        { disinfectant_name: "Synthetic Spray", concentration: "1:10" },
      ),
    ).toBe(false);
  });

  it("never matches a different concentration (a different preparation)", () => {
    expect(
      isSameDisinfectantLine(
        { disinfectant_name: "Synthetic Spray", concentration: "ready to use" },
        { disinfectant_name: "Synthetic Spray", concentration: "1:10" },
      ),
    ).toBe(false);
  });

  it("never matches on a blank name", () => {
    expect(
      isSameDisinfectantLine(
        { disinfectant_name: "  ", concentration: "" },
        { disinfectant_name: "", concentration: "" },
      ),
    ).toBe(false);
  });
});

describe("HON-304 previous batch offers", () => {
  const next = { disinfectant_name: "Synthetic Spray", concentration: "1:10", date_prepared: "2026-12-17" };

  it("offers an open batch of the same line", () => {
    expect(previousBatchOffers([batch()], next).map((b) => b.id)).toEqual(["b1"]);
  });

  it("never offers a batch that is already discarded", () => {
    expect(previousBatchOffers([batch({ date_discarded: "2026-12-10" })], next)).toEqual([]);
  });

  it("never offers a different disinfectant or concentration", () => {
    const offers = previousBatchOffers(
      [batch({ id: "other-name", disinfectant_name: "Synthetic Wipe" }), batch({ id: "other-conc", concentration: "1:5" })],
      next,
    );
    expect(offers).toEqual([]);
  });

  it("never offers a batch prepared after the new one", () => {
    expect(previousBatchOffers([batch({ date_prepared: "2026-12-18" })], next)).toEqual([]);
  });

  it("offers nothing until a name is entered", () => {
    expect(previousBatchOffers([batch()], { ...next, disinfectant_name: "" })).toEqual([]);
  });

  it("lists the newest open batch first", () => {
    const offers = previousBatchOffers(
      [batch({ id: "old", date_prepared: "2026-11-01" }), batch({ id: "new", date_prepared: "2026-12-01" })],
      next,
    );
    expect(offers.map((b) => b.id)).toEqual(["new", "old"]);
  });
});
