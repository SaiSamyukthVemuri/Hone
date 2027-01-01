import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NumberPlan } from "@/lib/sms/number-plan";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { pickerMessage, setupNeedsHone } from "@/lib/sms/sender-picker-copy";
import { InMemoryProvisioningStore } from "./helpers/in-memory-provisioning-store";

vi.mock("@/lib/sms/studio-pause", async (load) => ({ ...(await load<object>()), studioSmsPaused: async () => false }));
const { provisionStudioSmsSender } = await import("@/lib/sms/provisioning");

const STUDIO = "11111111-1111-4111-8111-111111111111";
const OWNER = "44444444-4444-4444-8444-444444444444";
const NUMBER = "+18445550123";
const OTHER = "+18445550124";
let store: InMemoryProvisioningStore;
let provider: FakeSmsProvisioningProvider;
let asked: number;
let boughtWhenAsked: number[];
const buy = (plan: NumberPlan | (() => NumberPlan) = "ok", phoneNumber = NUMBER) => provisionStudioSmsSender({
  store, provider, studioId: STUDIO, studioCreatedAt: "2026-12-27T00:00:00Z", actorUserId: OWNER, country: "US", areaCode: null, phoneNumber,
  inboundWebhookUrl: "https://twin.example.test/in", statusCallbackUrl: "https://twin.example.test/status", testDestination: "", serviceLabel: "Maple", testBody: "",
  planForPurchase: async () => {
    asked += 1;
    boughtWhenAsked.push(provider.calls.purchase);
    return typeof plan === "function" ? plan() : plan;
  },
});

beforeEach(() => {
  store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
  provider = new FakeSmsProvisioningProvider();
  asked = 0;
  boughtWhenAsked = [];
});

describe("the plan is asked once more right before Hone pays", () => {
  it("with a paid plan the number is bought, and the question came before the purchase", async () => {
    expect(await buy()).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: NUMBER });
    expect([asked, provider.calls.purchase, boughtWhenAsked]).toEqual([1, 1, [0]]);
  });
  it.each([["no_plan", "no_paid_plan", "paid plan"], ["unreadable", "plan_unreadable", "could not check your plan"]] as const)("a plan that is %s by now: nothing is bought, and the owner reads why", async (plan, reason, words) => {
    const out = await buy(plan);
    expect(out).toEqual({ ok: false, result: "refused", reason });
    expect([provider.calls.purchase, provider.calls.createService, provider.ownedNumbers()]).toEqual([0, 0, []]);
    expect(pickerMessage(out)).toContain(words);
    expect(setupNeedsHone(out)).toBe(false);
  });
  it.each(["no_plan", "unreadable"] as const)("a plan turning %s during the purchase lease renewal buys nothing", async (late) => {
    let payment: NumberPlan = "ok";
    let atPurchase = false;
    const holds = provider.accountHoldsNumber.bind(provider);
    vi.spyOn(provider, "accountHoldsNumber").mockImplementation(async () => {
      const inventory = await holds();
      atPurchase = true;
      return inventory;
    });
    const renew = store.renewLease.bind(store);
    vi.spyOn(store, "renewLease").mockImplementation(async (input) => {
      const renewed = await renew(input);
      if (atPurchase) payment = late;
      return renewed;
    });
    const reserve = vi.spyOn(store, "allowPurchase");
    expect(await buy(() => payment)).toMatchObject({
      ok: false, result: "refused", reason: late === "no_plan" ? "no_paid_plan" : "plan_unreadable",
    });
    expect(asked).toBe(1);
    expect(reserve).not.toHaveBeenCalled();
    expect([provider.calls.purchase, provider.calls.createService, provider.ownedNumbers()]).toEqual([0, 0, []]);
  });
  it("once the plan is paid, the same number is bought on the next press", async () => {
    await buy("no_plan");
    expect(await buy()).toMatchObject({ ok: true, phoneNumber: NUMBER });
    expect(provider.calls.purchase).toBe(1);
  });
  it("two presses at once buy one number", async () => {
    const outcomes = await Promise.all([buy(), buy()]);
    expect(outcomes.map((o) => o.result).sort()).toEqual(["awaiting_verification", "in_progress"]);
    expect(provider.calls.purchase).toBe(1);
  });
});

describe("a purchase that Twilio did not report", () => {
  it("is found by the next press and kept; no plan is asked, because nothing is bought", async () => {
    provider.script.purchaseThenLoseResponse = true;
    expect(await buy()).toMatchObject({ ok: false, reason: "provider_timeout" });
    provider.script.purchaseThenLoseResponse = false;
    expect(await buy("no_plan")).toMatchObject({ ok: true, adopted: true, phoneNumber: NUMBER });
    expect([asked, provider.calls.purchase]).toEqual([1, 1]);
  });
  it("sits in the account under another key: no second number is bought, and Hone is called", async () => {
    provider.script.accountHoldsNumber = true;
    const out = await buy("ok", OTHER);
    expect(out).toMatchObject({ ok: false, result: "failed", reason: "provider_resource_mismatch" });
    expect(out).not.toHaveProperty("claimReleased");
    expect([asked, provider.calls.purchase]).toEqual([0, 0]);
    expect(setupNeedsHone(out)).toBe(true);
  });
  it("an account that cannot be read buys nothing", async () => {
    vi.spyOn(provider, "accountHoldsNumber").mockResolvedValue({ ok: false, code: "provider_unavailable", retryable: true });
    expect(await buy()).toMatchObject({ ok: false, result: "failed", reason: "provider_unavailable" });
    expect(provider.calls.purchase).toBe(0);
  });
});
