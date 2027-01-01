import { describe, expect, it } from "vitest";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
const WILLOW = "+14165550100";
const WILLOW_PN = "PN" + "a".repeat(32);
const FREE = "+14165550777";
const CLAIM = "hone-sms-claim-test";
function preOwned() {
  return new FakeSmsProvisioningProvider({
    preOwnedNumbers: { [WILLOW]: WILLOW_PN },
    accountServices: [{ sid: "MG" + "b".repeat(32), numbers: [WILLOW] }],
  });
}
describe("a pre-owned number is owned on EVERY surface", () => {
  it("ownedNumbers() includes it", () => {
    expect(preOwned().ownedNumbers()).toContain(WILLOW);
  });
  it("isNumberAvailable() says NO", async () => {
    const p = preOwned();
    const r = await p.isNumberAvailable({ country: "CA", phoneNumber: WILLOW });
    expect(r.ok && r.available).toBe(false);
  });
  it("searchAvailableNumbers() never advertises it", async () => {
    const p = preOwned();
    const r = await p.searchAvailableNumbers({ country: "CA", areaCode: "416", limit: 50 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.candidates.map((c) => c.phoneNumber)).not.toContain(WILLOW);
  });
  it("purchaseNumber() REFUSES it rather than creating a duplicate", async () => {
    const p = preOwned();
    const r = await p.purchaseNumber({ authorize: async () => true, claimKey: CLAIM, phoneNumber: WILLOW });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.code).toBe("number_no_longer_available");
    expect(p.ownedNumbers().filter((n) => n === WILLOW)).toHaveLength(1);
  });
});
describe("THE COLLISION: the three answers must agree", () => {
  it("a number cannot be both already-owned and purchasable", async () => {
    const p = preOwned();
    const lookup = await p.lookupOwnedNumber({
      phoneNumber: WILLOW,
      expectedMessagingServiceSid: "MG" + "b".repeat(32),
    });
    expect(lookup.ok && lookup.facts.phoneNumberSid).toBe(WILLOW_PN);
    const avail = await p.isNumberAvailable({ country: "CA", phoneNumber: WILLOW });
    expect(avail.ok && avail.available).toBe(false);
    const buy = await p.purchaseNumber({ authorize: async () => true, claimKey: CLAIM, phoneNumber: WILLOW });
    expect(buy.ok).toBe(false);
  });
});
describe("genuinely available numbers are unaffected", () => {
  it("a free number is still available, searchable and purchasable", async () => {
    const p = preOwned();
    const avail = await p.isNumberAvailable({ country: "CA", phoneNumber: FREE });
    expect(avail.ok && avail.available).toBe(true);
    const buy = await p.purchaseNumber({ authorize: async () => true, claimKey: CLAIM, phoneNumber: FREE });
    expect(buy.ok).toBe(true);
    expect(p.ownedNumbers()).toContain(FREE);
    const after = await p.isNumberAvailable({ country: "CA", phoneNumber: FREE });
    expect(after.ok && after.available).toBe(false);
  });
  it("a fake with NO preOwnedNumbers behaves exactly as before", async () => {
    const p = new FakeSmsProvisioningProvider();
    expect(p.ownedNumbers()).toEqual([]);
    const buy = await p.purchaseNumber({ authorize: async () => true, claimKey: CLAIM, phoneNumber: FREE });
    expect(buy.ok).toBe(true);
  });
});
