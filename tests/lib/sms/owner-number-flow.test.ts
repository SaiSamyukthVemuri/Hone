import { beforeEach, describe, expect, it, vi } from "vitest";
import { US_STUDIO_ACCOUNT } from "@/tests/fixtures/twilio-accounts";
import { pickerSearch, pickerSelect, type PickerContext } from "@/lib/sms/sender-picker";
import { FakeSmsProvisioningProvider, type FakeProviderScript } from "@/lib/sms/provider/fake-provider";
import { senderApproval } from "@/lib/sms/sender-status";
import type { StudioSenderResolution } from "@/lib/sms/studio-sender";
import { textingOverview, type TextingFacts, type TextingRoute } from "@/lib/sms/texting-overview";
import { textingSetupView } from "@/lib/sms/texting-setup-view";
import { checkOwnerTestVerification, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { InMemoryProvisioningStore, type Row } from "./helpers/in-memory-provisioning-store";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
// Constraint: the picker half opens the closed Canadian local way; the page half keeps what the app really offers.
vi.mock("@/lib/sms/sender-picker", async () => {
  vi.doMock("@/lib/sms/own-number-countries", () => ({ ownNumberPath: () => null }));
  const real = await vi.importActual<typeof import("@/lib/sms/sender-picker")>("@/lib/sms/sender-picker");
  vi.doUnmock("@/lib/sms/own-number-countries");
  return real;
});
const STUDIO = "studio-a";
const OWNER = "user-owner-a";
const BASE = "https://twin.example.test";
const ENV = {
  TWILIO_WEBHOOK_BASE_URL: BASE,
  HONE_SMS_PROVISIONING_FAKE: "allow",
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
const OWNER_PHONE = "+14165559999";
const APPROVING_VERIFY = { start: async () => "started" as const, check: async () => "approved" as const };
const IDENTITY = { displayName: "Willow Studio", helpContact: "help@willow.example", confirmed: true };
const CONSENT = { testText: true, clientsOptIn: true };
let store: InMemoryProvisioningStore;
let verifications: InMemoryTestVerificationStore;
beforeEach(() => {
  store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
  verifications = new InMemoryTestVerificationStore([{ userId: OWNER, studioId: STUDIO }]);
});
const ctx = (provider: FakeSmsProvisioningProvider): PickerContext => ({
  actor: { role: "owner", userId: OWNER, studioId: STUDIO, studioCreatedAt: "2026-12-23T00:00:00Z", studioName: "Maple" },
  env: ENV,
  provider,
  store,
  consents: new InMemoryOwnerConsentRecorder(),
  testVerifications: verifications,
  confirmedCountry: "CA" as const,
  holdsClaim: store.rows.some((r) => r.status !== "released"),
  rateLimit: async () => ({ allowed: true as const }),
});
async function verified(): Promise<string> {
  verifications.advance(3601);
  const started = await startOwnerTestVerification({ store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, phoneSuppression: async () => ({ ok: true, suppressed: false }), env: ENV, studioId: STUDIO, ownerUserId: OWNER, phone: OWNER_PHONE });
  if (!started.ok) throw new Error(started.reason);
  const checked = await checkOwnerTestVerification({ store: verifications, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId: started.verificationId, phone: OWNER_PHONE, code: "123456", provider: APPROVING_VERIFY });
  if (!checked.ok) throw new Error(checked.reason);
  return started.verificationId;
}
const NO_SENDER: StudioSenderResolution = { ok: false, reason: "no_active_sender" };
function routeOf(resolution: StudioSenderResolution): TextingRoute {
  if (!resolution.ok) return { kind: resolution.reason === "no_active_sender" ? "none" : "unreadable" };
  return { kind: resolution.source === "studio" ? "own" : "shared", phone: resolution.senderE164 };
}
const screen = (row: Row | undefined, resolution: StudioSenderResolution = NO_SENDER, campaign: string | null = null) => {
  const facts: TextingFacts = {
    country: "CA", sender: row ? { status: row.status, phoneNumber: row.phoneNumber } : null, approval: senderApproval(resolution, row?.phoneNumber ?? null, campaign), carrierReason: null,
    shared: { kind: "not_requested" }, route: routeOf(resolution), pause: "not_paused", limit: null, delivery: "live", switches: { send_confirmation_sms: true },
  };
  return { delivers: textingOverview(facts).delivers, view: textingSetupView(facts, { sharedNumberOpen: true, ownNumberOpen: true, carrierFormOpen: true, resume: null }) };
};
async function chooseAndProvision(script: FakeProviderScript = {}) {
  const provider = new FakeSmsProvisioningProvider(script);
  const found = await pickerSearch(ctx(provider), { country: "CA", areaCode: "416" });
  return { provider, found, select: async (phoneNumber: string) => pickerSelect(ctx(provider), { country: "CA", areaCode: "416", phoneNumber, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }) };
}
describe("before anything: no sender, the studio's own toll-free number is offered in Canada", () => {
  it("no sender: step 1 with one way, and nothing is sending", () => {
    expect(screen(undefined)).toEqual({ delivers: false, view: { kind: "setup", step: 1, options: ["toll_free"] } });
  });
});
describe("search, choose, provision (fake provider), then the page through every approval state", () => {
  it("the chosen number becomes the ACTIVE sender; until the carrier approves, the page only says the request is waiting", async () => {
    const flow = await chooseAndProvision();
    expect(flow.found.ok).toBe(true);
    const chosen = (flow.found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    expect(await flow.select(chosen)).toMatchObject({ ok: true, result: "activated", phoneNumber: chosen });
    const row = store.live(STUDIO)!;
    expect(row.status).toBe("active");
    expect(flow.provider.calls.purchase).toBe(1);
    expect(flow.provider.calls.testSend).toBe(1);
    expect(screen(row, NO_SENDER, "pending")).toEqual({ delivers: false, view: { kind: "waiting", path: "dedicated" } });
    const approved: StudioSenderResolution = { ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: chosen };
    expect(screen(row, approved, "verified")).toEqual({ delivers: true, view: { kind: "ready", texting: "on", number: { kind: "own", phone: chosen }, unfinished: null, ownNumber: null } });
    expect(screen(row, NO_SENDER, "failed")).toMatchObject({ delivers: false, view: { kind: "changes_needed", path: "dedicated", refusal: { correction: { kind: "with_hone" } } } });
    expect(screen(row, NO_SENDER, "suspended")).toEqual({ delivers: false, view: { kind: "stopped", reason: "suspended", phone: chosen } });
    expect(screen(row, { ok: false, reason: "read_failed" }, "failed")).toEqual({ delivers: false, view: { kind: "stopped", reason: "unreadable", phone: chosen } });
  });
});
describe("provider error states (fake provider scripted to fail)", () => {
  it("search fails: the owner gets an error, nothing is claimed and nothing is bought", async () => {
    const flow = await chooseAndProvision({ searchFails: "provider_unavailable" });
    expect(flow.found.ok).toBe(false);
    expect(store.live(STUDIO)).toBeUndefined();
    expect(flow.provider.calls.purchase ?? 0).toBe(0);
  });
  it.each([
    ["the purchase", { purchaseFails: "provider_unavailable" }],
    ["the send test", { testSendFails: "provider_unavailable" }],
  ] as const)("%s fails: not activated, the record keeps the stored reason, and the page shows neither the reason nor a live number", async (_label, script) => {
    const flow = await chooseAndProvision(script as FakeProviderScript);
    const chosen = (flow.found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    const out = await flow.select(chosen);
    expect(out.ok).toBe(false);
    const row = store.live(STUDIO);
    expect(row?.status).not.toBe("active");
    expect(out).toMatchObject({ ok: false, result: "failed", reason: "provider_unavailable", retryable: true, parked: true });
    expect(row?.status).toBe("error");
    expect(row?.lastErrorCode).toBe("provider_unavailable");
    expect(screen(row)).toEqual({ delivers: false, view: { kind: "stopped", reason: "setup_failed", phone: row?.phoneNumber ?? null } });
    expect(JSON.stringify(screen(row))).not.toContain("provider_unavailable");
  });
});
