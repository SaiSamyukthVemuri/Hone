import { beforeEach, describe, expect, it, vi } from "vitest";
import { pickerSelect, type PickerContext } from "@/lib/sms/sender-picker";
import { RECOVERY_ROUTE_BY_ERROR_CODE } from "@/lib/sms/sender-status";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { InMemoryProvisioningStore } from "./helpers/in-memory-provisioning-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";

const STUDIO = "studio-a";
const OWNER = "owner-a";
const TOLL_FREE = /^\+1(800|833|844|855|866|877|888)\d{7}$/;
let store: InMemoryProvisioningStore;
let consents: InMemoryOwnerConsentRecorder;
let provider: FakeSmsProvisioningProvider;

beforeEach(() => {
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
  holdsClaim: false,
  rateLimit: async () => ({ allowed: true as const }),
  planForPurchase: async () => "ok" as const,
});
const press = (country: "US" | "CA" | null, phoneNumber = "") =>
  pickerSelect(ctx(country), {
    country: country ?? "CA", areaCode: null, phoneNumber, testDestination: "", testVerificationId: "",
    consent: { testText: true, clientsOptIn: true }, identity: { displayName: "Maple", helpContact: "help@maple.example", confirmed: true },
  });

describe("Hone picks the studio's own number", () => {
  it("one press buys one toll-free number, sends no test text and waits for the approval", async () => {
    const out = await press("US");
    expect(out).toMatchObject({ ok: true, result: "awaiting_verification" });
    expect(store.live(STUDIO)!.phoneNumber).toMatch(TOLL_FREE);
    expect([provider.calls.purchase, provider.calls.testSend ?? 0, consents.records.length]).toEqual([1, 0, 1]);
  });
  it("a number somebody else took is left alone and the next one is taken in the same press", async () => {
    const tried: string[] = [];
    vi.spyOn(provider, "purchaseNumber").mockImplementationOnce(async (input) => {
      tried.push(input.phoneNumber);
      return { ok: false, code: "number_no_longer_available", retryable: false } as never;
    });
    const out = await press("US");
    expect(out).toMatchObject({ ok: true, result: "awaiting_verification" });
    expect(tried).toHaveLength(1);
    expect(store.live(STUDIO)!.phoneNumber).not.toBe(tried[0]);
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
  it("picks nothing for a Canadian studio", async () => {
    expect(await press("CA")).toEqual({ ok: false, result: "refused", reason: "invalid_input" });
    expect([provider.calls.purchase ?? 0, consents.records.length]).toEqual([0, 0]);
  });
  it("a studio without a confirmed country gets nothing", async () => {
    expect(await press(null)).toEqual({ ok: false, result: "refused", reason: "country_not_confirmed" });
    expect(provider.calls.purchase ?? 0).toBe(0);
  });
});
