import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { pickerMessage } from "@/lib/sms/sender-picker-copy";
import { InMemoryProvisioningStore } from "./helpers/in-memory-provisioning-store";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";

vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: () => Promise.resolve() }));
const { pickerSearch, pickerSelect, PICKER_PAGE_SIZE } = await import("@/lib/sms/sender-picker");

// owner decision, 16 Dec 2026, "Twilio US self-service": the US journey on the fake provider, never Twilio.
const STUDIO = "11111111-1111-4111-8111-111111111111";
const OWNER = "44444444-4444-4444-8444-444444444444";
const ENV = {
  TWILIO_WEBHOOK_BASE_URL: "https://twin.example.test",
  HONE_SMS_PROVISIONING_FAKE: "allow",
};
const IDENTITY = { displayName: "Maple Studio", helpContact: "help@maple.example", confirmed: true };
const CONSENT = { testText: true, clientsOptIn: true };
const TOLL_FREE = /^\+1(800|833|844|855|866|877|888)[2-9][0-9]{6}$/;

let store: InMemoryProvisioningStore;
let provider: FakeSmsProvisioningProvider;
let consents: InMemoryOwnerConsentRecorder;
let limited: Set<"refresh" | "submit">;
let limitCalls: string[];

type Over = { confirmedCountry?: "US" | "CA" | null; holdsClaim?: boolean };
const ctx = (over: Over = {}) => ({
  actor: { role: "owner", userId: OWNER, studioId: STUDIO, studioCreatedAt: "2026-12-23T00:00:00Z", studioName: "Maple" },
  env: ENV,
  provider,
  store,
  planForPurchase: async () => "ok" as const,
  consents,
  testVerifications: new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]),
  confirmedCountry: over.confirmedCountry === undefined ? ("US" as const) : over.confirmedCountry,
  holdsClaim: over.holdsClaim ?? store.live(STUDIO) !== undefined,
  rateLimit: async (action: "refresh" | "submit") => {
    limitCalls.push(action);
    return limited.has(action) ? { allowed: false as const, retryAfterSeconds: 60 } : { allowed: true as const };
  },
});
const select = (phoneNumber: string, over: Over = {}) =>
  pickerSelect(ctx(over), { country: "US", areaCode: null, phoneNumber, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT });
async function firstPage() {
  const found = await pickerSearch(ctx(), { country: "US", areaCode: null, page: 0 });
  if (!found.ok) throw new Error(found.reason);
  return found;
}

const PROCESS_ENV = ["VERCEL_ENV", "HONE_SMS_STUDIO_ALLOWLIST"] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
  provider = new FakeSmsProvisioningProvider({});
  consents = new InMemoryOwnerConsentRecorder();
  limited = new Set();
  limitCalls = [];
  for (const k of PROCESS_ENV) saved[k] = process.env[k];
  process.env.VERCEL_ENV = "production";
  delete process.env.HONE_SMS_STUDIO_ALLOWLIST;
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  for (const k of PROCESS_ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe("country: setup follows the studio's confirmed country, never a default", () => {
  it("with no confirmed country, search and select are refused before any provider call", async () => {
    expect(await pickerSearch(ctx({ confirmedCountry: null }), { country: "US", areaCode: null, page: 0 })).toEqual({ ok: false, reason: "country_not_confirmed" });
    expect(await select("+18445550100", { confirmedCountry: null })).toEqual({ ok: false, result: "refused", reason: "country_not_confirmed" });
    expect(provider.calls.search).toBe(0);
    expect(provider.calls.purchase).toBe(0);
  });
  it("a posted country that differs from the confirmed one is refused", async () => {
    expect(await pickerSearch(ctx({ confirmedCountry: "CA" }), { country: "US", areaCode: null, page: 0 })).toEqual({ ok: false, reason: "invalid_input" });
    expect(provider.calls.search).toBe(0);
  });
  it("an empty posted country uses the confirmed one", async () => {
    const found = await pickerSearch(ctx(), { country: "", areaCode: null, page: 0 });
    expect(found.ok).toBe(true);
  });
});

describe("numbers: five standard toll-free numbers at a time, no area code, no purchase while browsing", () => {
  it("shows five toll-free numbers in North American format, and Show more numbers pages further", async () => {
    const first = await firstPage();
    expect(PICKER_PAGE_SIZE).toBe(5);
    expect(first.candidates).toHaveLength(5);
    expect(first.hasMore).toBe(true);
    for (const c of first.candidates) {
      expect(c.phoneNumber).toMatch(TOLL_FREE);
      expect(c.formatted).toMatch(/^\(8\d\d\) \d{3}-\d{4}$/);
    }
    const second = await pickerSearch(ctx(), { country: "US", areaCode: null, page: 1 });
    if (!second.ok) throw new Error(second.reason);
    expect(second.candidates).toHaveLength(5);
    const seen = new Set(first.candidates.map((c) => c.phoneNumber));
    for (const c of second.candidates) expect(seen.has(c.phoneNumber)).toBe(false);
    expect(provider.calls.purchase).toBe(0);
    expect(store.live(STUDIO)).toBeUndefined();
  });
  it("a US area code is refused: no area-code search", async () => {
    expect(await pickerSearch(ctx(), { country: "US", areaCode: "212", page: 0 })).toEqual({ ok: false, reason: "invalid_input" });
    expect(provider.calls.search).toBe(0);
  });
});

describe("purchase: revalidated, idempotent, rate-protected, one number per studio", () => {
  it("two submits buy one number", async () => {
    const { candidates } = await firstPage();
    const [a, b] = await Promise.all([select(candidates[0]!.phoneNumber), select(candidates[0]!.phoneNumber)]);
    expect([a.ok, b.ok]).toContain(true);
    expect(provider.calls.purchase).toBe(1);
    expect(store.live(STUDIO)!.phoneNumber).toBe(candidates[0]!.phoneNumber);
  });

  it("a retry after a purchase whose answer was lost keeps the number and buys nothing more", async () => {
    const { candidates } = await firstPage();
    const chosen = candidates[0]!.phoneNumber;
    provider.script.purchaseThenLoseResponse = true;
    const lost = await select(chosen);
    expect(lost).toMatchObject({ ok: false, result: "failed", mayOwnUnfinalizedResources: true });
    provider.script.purchaseThenLoseResponse = false;
    const retried = await select(chosen);
    expect(retried).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: chosen });
    expect(provider.calls.purchase).toBe(1);
    expect(store.live(STUDIO)!.phoneNumber).toBe(chosen);
  });

  it("a number taken since the list was shown is refused gracefully, and another from the same list can be chosen", async () => {
    const { candidates } = await firstPage();
    provider.script.unavailableNumbers = [candidates[0]!.phoneNumber];
    const taken = await select(candidates[0]!.phoneNumber);
    expect(taken).toEqual({ ok: false, result: "refused", reason: "number_taken" });
    expect(pickerMessage(taken)).toBe("That number was just taken, choose another.");
    expect(provider.calls.purchase).toBe(0);
    expect(store.live(STUDIO)).toBeUndefined();
    const next = await select(candidates[1]!.phoneNumber);
    expect(next).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: candidates[1]!.phoneNumber });
    expect(provider.calls.purchase).toBe(1);
  });

  it("a studio that already holds a number keeps it: a second number is refused and nothing is bought", async () => {
    const { candidates } = await firstPage();
    await select(candidates[0]!.phoneNumber);
    const second = await select(candidates[1]!.phoneNumber);
    expect(second.ok).toBe(false);
    expect(provider.calls.purchase).toBe(1);
    expect(store.live(STUDIO)!.phoneNumber).toBe(candidates[0]!.phoneNumber);
  });

  it("refresh and submit are rate-protected: a limited request reaches no provider", async () => {
    limited = new Set(["refresh", "submit"]);
    expect(await pickerSearch(ctx(), { country: "US", areaCode: null, page: 0 })).toEqual({ ok: false, reason: "rate_limited" });
    expect(await select("+18445550100")).toEqual({ ok: false, result: "refused", reason: "rate_limited" });
    expect(limitCalls).toEqual(["refresh", "submit"]);
    expect(provider.calls.search).toBe(0);
    expect(provider.calls.availability).toBe(0);
    expect(provider.calls.purchase).toBe(0);
    expect(pickerMessage({ ok: false, reason: "rate_limited" })).toMatch(/wait/i);
  });
});

describe("managed US setup after a lost number", () => {
  it.each(["sponsored","paid","sponsor_revoked","account_stopped","unreadable"] as const)(
    "rechecks %s after releasing the claim and never chooses for the owner", async (decision) => {
      const { usOwnerAccess } = await import("@/lib/sms/us-texting-access");
      const initial = decision === "paid" ? "paid" : "sponsored";
      const rpc = vi.fn(async () => ({ data: store.releaseCalls.length ? decision : initial, error: null }));
      const gate = await usOwnerAccess({ rpc } as unknown as Parameters<typeof usOwnerAccess>[0], STUDIO, OWNER, "setup");
      if (gate.kind !== "managed") throw new Error("Missing synthetic owner access");
      const { candidates } = await firstPage();
      const [old, next] = [candidates[0]!.phoneNumber, candidates[1]!.phoneNumber];
      const available = provider.isNumberAvailable.bind(provider);
      let checks = 0;
      vi.spyOn(provider, "isNumberAvailable").mockImplementation(async input =>
        ++checks === 2 ? { ok: true, available: false } : available(input));
      const choose = (phoneNumber: string) => {
        const owner = ctx();
        return pickerSelect({
          ...owner, actor: { ...owner.actor, usAccess: gate.access }, planForPurchase: () => gate.access.recheck("purchase"),
        }, { country: "US", areaCode: null, phoneNumber, testDestination: "", testVerificationId: "", identity: IDENTITY, consent: CONSENT });
      };
      const first = await choose(old);
      expect(store.releaseCalls).toHaveLength(1);
      expect(store.live(STUDIO)).toBeUndefined();
      expect(provider.calls.purchase).toBe(0);
      expect(rpc).toHaveBeenLastCalledWith("us_texting_entitlement", {
        p_studio_id: STUDIO, p_owner_user_id: OWNER, p_stage: "setup",
      });
      if (decision === "sponsored" || decision === "paid") {
        expect(first).toEqual({ ok: false, result: "refused", reason: "number_taken" });
        expect(pickerMessage(first)).toContain("choose another");
        expect(await choose(next)).toMatchObject({ ok: true, result: "awaiting_verification", phoneNumber: next });
        expect(provider.calls.purchase).toBe(1);
      } else {
        expect(first).toEqual({ ok: false, result: "refused", reason: "selection_held" });
        expect(pickerMessage(first)).toContain("Do not retry");
        expect(pickerMessage(first)).toContain("Contact Hone support");
        expect(pickerMessage(first)).not.toMatch(/choose another|paid plan|emails still/i);
      }
    });
});
