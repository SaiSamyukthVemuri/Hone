import { beforeEach, describe, expect, it, vi } from "vitest";
import { pickerSearch, pickerSelect, type PickerContext } from "@/lib/sms/sender-picker";
import { createProvisioningStore } from "@/lib/sms/provisioning-store";
import { pickerMessage } from "@/lib/sms/sender-picker-copy";
import { RECOVERY_ROUTE_BY_ERROR_CODE } from "@/lib/sms/sender-status";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { InMemoryProvisioningStore } from "./helpers/in-memory-provisioning-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";

const { alerts } = vi.hoisted(() => ({ alerts: vi.fn(async (_alert: Record<string, unknown>) => undefined) }));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: alerts }));

const STUDIO = "studio-a";
const OWNER = "owner-a";
const TOLL_FREE = /^\+1(800|833|844|855|866|877|888)\d{7}$/;
let store: InMemoryProvisioningStore;
let consents: InMemoryOwnerConsentRecorder;
let provider: FakeSmsProvisioningProvider;
let plan: "ok" | "no_plan";

beforeEach(() => {
  alerts.mockClear();
  plan = "ok";
  store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
  consents = new InMemoryOwnerConsentRecorder();
  provider = new FakeSmsProvisioningProvider();
});

const ctx = (country: "US" | "CA" | null): PickerContext => ({
  actor: { role: "owner", userId: OWNER, studioId: STUDIO, studioCreatedAt: "2026-12-23T00:00:00Z", studioName: "Maple" },
  env: { TWILIO_WEBHOOK_BASE_URL: "https://twin.example.test" },
  provider,
  store,
  consents,
  testVerifications: new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]),
  confirmedCountry: country,
  holdsClaim: store.live(STUDIO) !== undefined,
  rateLimit: async () => ({ allowed: true as const }),
  planForPurchase: async () => plan,
});
const FIRST = "+18445550100";
const press = (country: "US" | "CA" | null, phoneNumber = FIRST) =>
  pickerSelect(ctx(country), {
    country: country ?? "CA", areaCode: null, phoneNumber, testDestination: "", testVerificationId: "",
    consent: { testText: true, clientsOptIn: true }, identity: { displayName: "Maple", helpContact: "help@maple.example", confirmed: true },
  });

describe("the owner picks the studio's own number", () => {
  it("the list holds five toll-free numbers, and more on the next page", async () => {
    const pages = [await pickerSearch(ctx("US"), { country: "US", areaCode: null }), await pickerSearch(ctx("US"), { country: "US", areaCode: null, page: 1 })];
    const listed = pages.map((page) => (page.ok ? page.candidates.map((c) => c.phoneNumber) : []));
    expect(listed.map((numbers) => numbers.length)).toEqual([5, 5]);
    for (const number of listed.flat()) expect(number).toMatch(TOLL_FREE);
    expect(new Set(listed.flat()).size).toBe(10);
    expect(provider.calls.purchase ?? 0).toBe(0);
  });
  it("one press buys exactly the chosen number, sends no test text and waits for the approval", async () => {
    const list = await pickerSearch(ctx("US"), { country: "US", areaCode: null });
    const chosen = list.ok ? list.candidates[3]!.phoneNumber : "";
    const out = await press("US", chosen);
    expect(out).toMatchObject({ ok: true, result: "awaiting_verification" });
    expect(store.live(STUDIO)!.phoneNumber).toBe(chosen);
    expect([provider.calls.purchase, provider.calls.testSend ?? 0, consents.records.length]).toEqual([1, 0, 1]);
  });
  it("a number somebody else took meanwhile: the owner is told, no other one is bought, and the next choice works", async () => {
    const tried: string[] = [];
    vi.spyOn(provider, "purchaseNumber").mockImplementationOnce(async (input) => {
      tried.push(input.phoneNumber);
      return { ok: false, code: "number_no_longer_available", retryable: false } as never;
    });
    expect(await press("US")).toEqual({ ok: false, result: "refused", reason: "number_taken" });
    expect([tried, provider.calls.purchase ?? 0, store.live(STUDIO)]).toEqual([[FIRST], 0, undefined]);
    expect(await press("US", "+18445550101")).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: "+18445550101" });
  });
  it.each(["US", "CA"] as const)("%s: a local number posted by hand is refused before anything is recorded or bought", async (country) => {
    expect(await press(country, "+14165550123")).toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect([provider.calls.purchase ?? 0, consents.records.length]).toEqual([0, 0]);
  });
  it("a purchase refused for want of money is parked, and the same press later finishes it with one number", async () => {
    provider.reset({ purchaseFails: "purchase_refused" });
    expect(await press("US")).toMatchObject({ ok: false, result: "failed", reason: "purchase_refused", retryable: true, parked: true, mayOwnUnfinalizedResources: false });
    const parked = store.live(STUDIO)!;
    expect([parked.status, RECOVERY_ROUTE_BY_ERROR_CODE.purchase_refused]).toEqual(["error", "retry"]);
    provider.reset({});
    expect(await press("US", parked.claimedPhoneNumber!)).toMatchObject({ ok: true, result: "awaiting_verification" });
    expect(store.live(STUDIO)!.phoneNumber).toBe(parked.claimedPhoneNumber);
  });
  it("without a choice nothing is bought", async () => {
    expect(await press("US", "")).toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect([provider.calls.purchase ?? 0, consents.records.length]).toEqual([0, 0]);
  });
  it("buys nothing for a Canadian studio", async () => {
    expect(await press("CA")).toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect([provider.calls.purchase ?? 0, consents.records.length]).toEqual([0, 0]);
  });
  it("a studio without a confirmed country gets nothing", async () => {
    expect(await press(null)).toEqual({ ok: false, result: "refused", reason: "country_not_confirmed" });
    expect(provider.calls.purchase ?? 0).toBe(0);
  });
});

describe("Hone's own limit on the numbers it buys", () => {
  it("each number bought is one alert by email, without the phone, and the studio's members can't see it", async () => {
    expect(await press("US")).toMatchObject({ ok: true });
    expect(alerts).toHaveBeenCalledTimes(1);
    const alert = alerts.mock.calls[0]![0];
    expect(alert).toMatchObject({ severity: "critical", event: "texting_number_bought", safeDetails: { studio_id: STUDIO }, dedupeKey: store.live(STUDIO)!.claimKey });
    expect(alert).not.toHaveProperty("studioId");
    expect(JSON.stringify(alert)).not.toContain(FIRST.slice(2));
  });
  it("a purchase whose answer was lost: the next press finds the number, buys none, and tells it under the same key", async () => {
    provider.reset({ purchaseFails: "provider_timeout" });
    expect(await press("US")).toMatchObject({ ok: false, reason: "provider_timeout", mayOwnUnfinalizedResources: true });
    expect(alerts).not.toHaveBeenCalled();
    provider.reset();
    const claim = store.live(STUDIO)!.claimKey;
    await provider.purchaseNumber({ authorize: async () => true, claimKey: claim, phoneNumber: FIRST });
    const bought = provider.calls.purchase;
    expect(await press("US")).toMatchObject({ ok: true, adopted: true });
    expect([provider.calls.purchase, store.purchaseQuestions]).toEqual([bought, 1]);
    expect(alerts.mock.calls.map(([a]) => [a.event, a.dedupeKey])).toEqual([["texting_number_bought", claim]]);
  });
  it.each(["day_limit", "held_limit"] as const)("%s: nothing is bought, Hone is told, and the same number can be had later", async (answer) => {
    store.purchaseAnswer = answer;
    const out = await press("US");
    expect(out).toEqual({ ok: false, result: "refused", reason: "number_limit" });
    expect(provider.calls.purchase ?? 0).toBe(0);
    expect(alerts.mock.calls.map(([a]) => [a.event, a.severity, (a.safeDetails as { limit: string }).limit])).toEqual([["texting_number_limit_reached", "critical", answer]]);
    expect(pickerMessage(out)).toBe("Hone can't add a new texting number right now. Hone has been told. Your details are saved and nothing was bought. Try again tomorrow. Your email settings stay the same.");
    expect(store.live(STUDIO)).toMatchObject({ status: "error", lastErrorCode: "purchase_refused", claimedPhoneNumber: FIRST });
    store.purchaseAnswer = "allowed";
    expect(await press("US")).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: FIRST });
    expect(provider.calls.purchase).toBe(1);
  });
  it("a studio without a paid plan is not counted and reads about the plan, not about a limit", async () => {
    plan = "no_plan";
    store.purchaseAnswer = "day_limit";
    expect(await press("US")).toEqual({ ok: false, result: "refused", reason: "no_paid_plan" });
    expect([store.purchaseQuestions, provider.calls.purchase ?? 0, alerts.mock.calls.length]).toEqual([0, 0, 0]);
  });
  it("no plan in the last question: nothing is bought, and no alert", async () => {
    store.purchaseAnswer = "no_plan";
    expect(await press("US")).toEqual({ ok: false, result: "refused", reason: "no_paid_plan" });
    expect([provider.calls.purchase ?? 0, alerts.mock.calls.length]).toEqual([0, 0]);
  });
  it.each([["unreadable", { result: "failed", reason: "provider_unavailable", retryable: true }], ["lease_lost", { result: "lease_lost" }]] as const)("%s: nothing is bought", async (answer, expected) => {
    store.purchaseAnswer = answer;
    expect(await press("US")).toMatchObject({ ok: false, ...expected });
    expect(provider.calls.purchase ?? 0).toBe(0);
  });
});

describe("the question to the database", () => {
  const ask = (data: unknown, error: unknown = null) => {
    const rpc = vi.fn(async () => ({ data, error }));
    const answer = createProvisioningStore({ rpc } as never, {} as never).allowPurchase({ studioId: STUDIO, claimKey: "k", leaseGeneration: 2 });
    return { rpc, answer };
  };
  it("carries the claim, and the operator's list never comes from the form", async () => {
    const { rpc, answer } = ask([{ answer: "day_limit", bought_today: 5, held_now: 9 }]);
    expect(await answer).toEqual({ answer: "day_limit", boughtToday: 5, heldNow: 9 });
    expect(rpc).toHaveBeenCalledWith("allow_studio_number_purchase", { p_studio_id: STUDIO, p_claim_key: "k", p_lease_generation: 2, p_needs_no_plan: false });
  });
  it.each([["an error", [{ answer: "allowed" }], { code: "57014" }], ["no row", [], null], ["an unknown word", [{ answer: "yes" }], null], ["nothing", null, null]])("%s allows nothing", async (_name, data, error) => {
    expect((await ask(data, error).answer).answer).toBe("unreadable");
  });
});
