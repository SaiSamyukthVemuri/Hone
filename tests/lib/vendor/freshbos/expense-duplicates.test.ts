/**
 * @license MIT
 * Vendored from Freshbos (https://github.com/wesbos/freshbos) at commit 80e65030bbfa26f36030f5687bbed747009303db,
 * file src/shared/expense-duplicates.test.ts. MIT License, Copyright (c) 2026 Freshbos contributors.
 * See lib/vendor/freshbos/LICENSE. Changes from upstream: test runner import vite-plus/test changed to vitest; module paths point at lib/vendor/freshbos.
 * Duplicate expense detection (#301).
 */
/* eslint-disable hone-comments/no-comments -- upstream source kept verbatim; see lib/vendor/freshbos/UPSTREAM.md */
import { describe, expect, it } from "vitest";
import {
  duplicateHeadline,
  duplicatesWithinBatch,
  findDuplicateGroups,
  isHighConfidenceDuplicate,
  findDuplicatesOf,
  merchantSimilarity,
  normalizeMerchant,
  scoreDuplicate,
} from "@/lib/vendor/freshbos/expense-duplicates";
import type { DuplicateCandidate } from "@/lib/vendor/freshbos/expense-duplicates";

const exp = (over: Partial<DuplicateCandidate> & { sourceId?: string }): DuplicateCandidate => ({
  date: "2027-03-03",
  amountMinor: 4250,
  currency: "USD",
  vendor: "Acme Inc.",
  ...over,
});

describe("merchant names", () => {
  it("reduces card-statement names to the merchant", () => {
    expect(normalizeMerchant("AMZN Mktp US*2K4AB1")).toBe("amazon");
    expect(normalizeMerchant("Amazon.com, Inc.")).toBe("amazon");
    expect(normalizeMerchant("SQ *JOES COFFEE #1234")).toBe("joes coffee");
    expect(normalizeMerchant("Café Délice")).toBe("cafe delice");
    expect(normalizeMerchant("")).toBe("");
  });

  it("scores how alike two merchants are", () => {
    expect(merchantSimilarity("AMZN Mktp US", "Amazon")).toBe(1);
    expect(merchantSimilarity("Joe's Coffee", "Joes Coffee Downtown")).toBe(0.9);
    expect(merchantSimilarity("Globex", "Initech")).toBeLessThan(0.4);
    expect(merchantSimilarity("Acme", "")).toBeNull();
  });
});

describe("scoring a pair", () => {
  it("flags the same amount, date and merchant, and says why", () => {
    const s = scoreDuplicate(exp({}), exp({ vendor: "ACME INC" }))!;
    expect(s.score).toBe(100);
    expect(s.reasons).toEqual(["Same amount", "Same date", "Same merchant"]);
  });

  it("catches a bank line a couple of days after the hand-entered expense", () => {
    const s = scoreDuplicate(
      exp({ vendor: "Amazon", date: "2027-03-01" }),
      exp({ vendor: "AMZN Mktp US*2K4", date: "2027-03-03" }),
    )!;
    expect(s.reasons).toContain("2 days apart");
    expect(s.score).toBeGreaterThanOrEqual(70);
  });

  it("needs the same amount and currency, within the sensitivity's days", () => {
    expect(scoreDuplicate(exp({}), exp({ amountMinor: 4251 }))).toBeNull();
    expect(scoreDuplicate(exp({}), exp({ currency: "CAD" }))).toBeNull();
    expect(scoreDuplicate(exp({}), exp({ date: "2027-03-08" }), "balanced")).toBeNull();
    expect(scoreDuplicate(exp({}), exp({ date: "2027-03-08" }), "loose")).not.toBeNull();
    expect(scoreDuplicate(exp({}), exp({ date: "2027-03-04" }), "strict")).toBeNull();
    expect(scoreDuplicate(exp({}), exp({}), "off")).toBeNull();
  });

  it("doesn't flag two different merchants on the same day", () => {
    const a = exp({ vendor: "Globex" });
    const b = exp({ vendor: "Initech" });
    expect(findDuplicatesOf(a, [{ ...b, sourceId: "2" }], "balanced")).toEqual([]);
  });

  it("always flags the same receipt file, whatever was typed", () => {
    const s = scoreDuplicate(
      exp({ receiptHashes: ["abc"], amountMinor: 100 }),
      exp({ receiptHashes: ["abc"], amountMinor: 999, vendor: "Other" }),
      "strict",
    )!;
    expect(s).toEqual({ score: 100, reasons: ["The same receipt file is attached"] });
  });
});

describe("finding duplicates", () => {
  it("lists the matches best first, leaving out the expense itself", () => {
    const candidate = exp({ sourceId: "1" });
    const out = findDuplicatesOf(candidate, [
      exp({ sourceId: "1" }),
      exp({ sourceId: "2", date: "2027-03-05", vendor: "Acme" }),
      exp({ sourceId: "3" }),
      exp({ sourceId: "4", amountMinor: 1 }),
    ]);
    expect(out.map((m) => m.sourceId)).toEqual(["3", "2"]);
  });

  it("groups a chain of look-alikes, by amount and receipt", () => {
    const groups = findDuplicateGroups([
      exp({ sourceId: "a", date: "2027-03-01" }),
      exp({ sourceId: "b", date: "2027-03-02" }),
      exp({ sourceId: "c", date: "2027-03-20" }),
      exp({ sourceId: "d", amountMinor: 1, receiptHashes: ["h"] }),
      exp({ sourceId: "e", amountMinor: 2, receiptHashes: ["h"], date: "2026-01-01" }),
    ]);
    expect(groups.map((g) => g.signature).sort()).toEqual(["a,b", "d,e"]);
    expect(groups.find((g) => g.signature === "d,e")!.reasons).toEqual([
      "The same receipt file is attached",
    ]);
  });

  it("words the warning before saving", () => {
    expect(
      duplicateHeadline(
        { vendor: "Acme", date: "2027-03-03", amountMinor: 4250, currency: "USD" },
        { money: (n, c) => `$${n.toFixed(2)} ${c}`, date: () => "Mar 3" },
      ),
    ).toBe("This looks like the $42.50 USD Acme expense from Mar 3.");
  });
});

describe("an import's rows that repeat each other (#338)", () => {
  it("points each repeat at the earlier row it copies, and leaves the first alone", () => {
    const out = duplicatesWithinBatch([
      exp({ vendor: "Acme Inc." }),
      exp({ vendor: "Initech", amountMinor: 999 }),
      exp({ vendor: "ACME INC", date: "2027-03-04" }),
      exp({ vendor: "Acme Inc." }),
      exp({ vendor: "Acme Inc.", currency: "EUR" }),
    ]);
    expect(out[0]).toBeNull();
    expect(out[1]).toBeNull();
    expect(out[2]).toMatchObject({
      index: 0,
      reasons: ["Same amount", "1 day apart", "Same merchant"],
    });
    // Row 3 is identical to row 0 (100) and close to row 2: the best match wins.
    expect(out[3]).toMatchObject({ index: 0, score: 100 });
    expect(out[4]).toBeNull();
  });

  it("follows the sensitivity", () => {
    const rows = [exp({}), exp({ date: "2027-03-08" })];
    expect(duplicatesWithinBatch(rows, "balanced")[1]).toBeNull();
    expect(duplicatesWithinBatch(rows, "loose")[1]).toMatchObject({ index: 0 });
    expect(duplicatesWithinBatch([exp({}), exp({})], "off")).toEqual([null, null]);
  });

  it("calls same amount, same merchant, a day apart or less high confidence", () => {
    const sameDay = duplicatesWithinBatch([exp({}), exp({})])[1]!;
    const dayApart = duplicatesWithinBatch([exp({}), exp({ date: "2027-03-04" })])[1]!;
    const threeApart = duplicatesWithinBatch([exp({}), exp({ date: "2027-03-06" })])[1]!;
    const noMerchant = duplicatesWithinBatch([exp({}), exp({ vendor: null })])[1]!;
    expect(isHighConfidenceDuplicate(sameDay.score)).toBe(true);
    expect(isHighConfidenceDuplicate(dayApart.score)).toBe(true);
    expect(isHighConfidenceDuplicate(threeApart.score)).toBe(false);
    expect(isHighConfidenceDuplicate(noMerchant.score)).toBe(false);
  });
});
