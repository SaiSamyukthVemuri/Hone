import { describe, expect, it } from "vitest";
import { resolvePrepareFormAmount } from "@/lib/billing/prepare-form-amount";

const reopen = { cancelledAttemptId: "att-old", amount: "90.00", reason: "" };
const base = { basis: "b1", reopen: null, latestAttemptId: "att-old", entry: null, defaultAmount: "60.00", defaultReason: "" };

describe("resolvePrepareFormAmount: typed, then reopen while its attempt is latest, then the default", () => {
  it.each([
    ["no reopen, nothing typed: the default", {}, "60.00", "", "default"],
    ["reopen while its attempt is latest", { reopen }, "90.00", "", "reopen"],
    ["reopen once another attempt is latest: the default", { reopen, latestAttemptId: "att-new" }, "60.00", "", "default"],
    ["reopen with no attempts listed: the default", { reopen, latestAttemptId: null }, "60.00", "", "default"],
    ["a typed amount beats the reopen", { reopen, entry: { basis: "b1", amount: "75.00" } }, "75.00", "", "typed"],
    ["a typed amount survives a newer attempt", { reopen, latestAttemptId: "att-new", entry: { basis: "b1", amount: "75.00", reason: "Shorter" } }, "75.00", "Shorter", "typed"],
    ["a typed reason alone keeps the reopen amount", { reopen, entry: { basis: "b1", reason: "Package" } }, "90.00", "Package", "reopen"],
    ["an entry from another basis is ignored", { entry: { basis: "b0", amount: "75.00", reason: "Old" } }, "60.00", "", "default"],
    ["the reopen beats a still-owes balance and its reason", { reopen: { ...reopen, amount: "50.00" }, defaultAmount: "90.00", defaultReason: "Collect recorded outstanding balance" }, "50.00", "", "reopen"],
    ["a still-owes balance is the default otherwise", { defaultAmount: "40.00", defaultReason: "Collect recorded outstanding balance" }, "40.00", "Collect recorded outstanding balance", "default"],
    ["a typed empty amount is still typed", { reopen, entry: { basis: "b1", amount: "" } }, "", "", "typed"],
  ] as const)("%s", (_name, over, amount, reason, source) => {
    expect(resolvePrepareFormAmount({ ...base, ...over })).toEqual({ amount, reason, amountSource: source });
  });
});
