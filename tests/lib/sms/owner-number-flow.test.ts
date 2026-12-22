import { beforeEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { pickerSearch, pickerSelect, type PickerContext } from "@/lib/sms/sender-picker";
import { FakeSmsProvisioningProvider, type FakeProviderScript } from "@/lib/sms/provider/fake-provider";
import { pickerVisibility } from "@/lib/sms/sender-picker-copy";
import { presentSenderStatus, senderApproval, type StudioSmsSenderState } from "@/lib/sms/sender-status";
import type { StudioSenderResolution } from "@/lib/sms/studio-sender";
import { displayTextNumber, textingOverview, type TextingRoute } from "@/lib/sms/texting-overview";
import { checkOwnerTestVerification, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { InMemoryProvisioningStore, type Row } from "./helpers/in-memory-provisioning-store";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";
const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { TextingOverviewCard } = await import("@/components/sms/TextingOverviewCard");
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
  actor: { role: "owner", userId: OWNER, studioId: STUDIO, studioName: "Willow" },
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
function asState(row: Row): StudioSmsSenderState {
  return {
    id: row.id,
    studio_id: row.studioId,
    provider: "twilio",
    status: row.status,
    country: "CA",
    requested_area_code: "416",
    phone_number: row.phoneNumber,
    provisioned_at: row.provisionedAt,
    last_test_ok_at: row.lastTestOkAt,
    last_error_code: row.lastErrorCode,
    last_error_at: row.lastErrorCode ? "2026-12-07T00:00:00Z" : null,
    released_at: null,
    created_at: "2026-12-07T00:00:00Z",
    updated_at: "2026-12-07T00:00:00Z",
  } as StudioSmsSenderState;
}
const NO_SENDER: StudioSenderResolution = { ok: false, reason: "no_active_sender" };
function routeOf(resolution: StudioSenderResolution): TextingRoute {
  if (!resolution.ok) return { kind: resolution.reason === "no_active_sender" ? "none" : "unreadable" };
  return { kind: resolution.source === "studio" ? "own" : "shared", phone: resolution.senderE164 };
}
const card = (row: Row | undefined, resolution: StudioSenderResolution = NO_SENDER, campaign: string | null = null) => {
  const approval = senderApproval(resolution, row?.phoneNumber ?? null, campaign);
  const view = presentSenderStatus({ ok: true, sender: row ? asState(row) : null }, approval);
  const overview = textingOverview({
    country: "CA", sender: row ? { status: row.status, phoneNumber: row.phoneNumber } : null, approval, carrierReason: null, registrationForm: false,
    shared: { kind: "not_requested" }, route: routeOf(resolution), pause: "not_paused", delivery: "live", switches: { send_confirmation_sms: true },
  });
  return { view, overview, html: renderToStaticMarkup(createElement(TextingOverviewCard, { overview }) as ReactNode), picker: pickerVisibility(view.tone, "fake") };
};
async function chooseAndProvision(script: FakeProviderScript = {}) {
  const provider = new FakeSmsProvisioningProvider(script);
  const found = await pickerSearch(ctx(provider), { country: "CA", areaCode: "416" });
  return { provider, found, select: async (phoneNumber: string) => pickerSelect(ctx(provider), { country: "CA", areaCode: "416", phoneNumber, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }) };
}
describe("before anything: no sender, the picker is offered, and the card does not say setup is unavailable", () => {
  it("no sender: 'No sender configured', picker shown", () => {
    const c = card(undefined);
    expect(c.view.headline).toBe("No sender configured");
    expect(c.html).toContain("Texting is not set up");
    expect(c.picker).toBe("picker");
    expect(`${c.view.detail} ${c.html}`).not.toMatch(/not available in Hone yet/i);
  });
});
describe("search, choose, provision (fake provider), then the card through every approval state", () => {
  it("the chosen number becomes the ACTIVE sender; until the carrier approves, the card says texts have not started", async () => {
    const flow = await chooseAndProvision();
    expect(flow.found.ok).toBe(true);
    const chosen = (flow.found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    expect(await flow.select(chosen)).toMatchObject({ ok: true, result: "activated", phoneNumber: chosen });
    const row = store.live(STUDIO)!;
    expect(row.status).toBe("active");
    expect(flow.provider.calls.purchase).toBe(1);
    expect(flow.provider.calls.testSend).toBe(1);
    const pending = card(row, NO_SENDER, "pending");
    expect(pending.view).toMatchObject({ headline: "Waiting for approval", phoneNumber: chosen, recovery: "none" });
    expect(pending.html).toContain("Waiting for approval");
    expect(pending.html).toContain("No texts go to clients until it is approved");
    expect(pending.html).toContain(displayTextNumber(chosen));
    expect(pending.overview.delivers).toBe(false);
    expect(pending.picker).toBe("already_has_sender");
    const approved = card(row, { ok: true, source: "studio", messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: chosen }, "verified");
    expect(approved.view).toMatchObject({ headline: "Verified \u2014 texting active", recovery: "none" });
    expect(approved.html).toContain("Texting is on");
    expect(approved.html).not.toContain("Hone support");
    for (const [campaign, headline] of [["failed", "Action required"], ["suspended", "Action required"]] as const) {
      const c = card(row, NO_SENDER, campaign);
      expect(c.view).toMatchObject({ headline, recovery: "support" });
      expect(c.html).toContain("Contact Hone support");
      expect(c.overview.delivers).toBe(false);
      expect(c.picker).toBe("already_has_sender");
    }
    const unknown = card(row, { ok: false, reason: "read_failed" }, "failed");
    expect(unknown.view.detail).toContain("could not be read");
    expect(unknown.view.recovery).toBe("none");
    expect(unknown.html).toContain("makes no claim that texts are going out");
    for (const c of [unknown, pending]) expect(c.html).not.toContain("Hone support");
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
  ] as const)("%s fails: not activated, and the status keeps the stored reason while the card shows neither the reason nor a live number", async (_label, script) => {
    const flow = await chooseAndProvision(script as FakeProviderScript);
    const chosen = (flow.found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    const out = await flow.select(chosen);
    expect(out.ok).toBe(false);
    const row = store.live(STUDIO);
    expect(row?.status).not.toBe("active");
    const c = card(row);
    expect(c.view.headline).toBe("Setup did not finish");
    expect(c.overview).toMatchObject({ state: "setup_stopped", delivers: false });
    expect(c.html).not.toContain("Texting is on");
    expect(c.html).not.toContain("Waiting for approval");
    expect(out).toMatchObject({ ok: false, result: "failed", reason: "provider_unavailable", retryable: true, parked: true });
    expect(row?.status).toBe("error");
    expect(row?.lastErrorCode).toBe("provider_unavailable");
    expect(c.view.tone).toBe("attention");
    expect(c.view.recovery).toBe("retry");
    expect(c.view.errorCode).toBe("provider_unavailable");
    expect(`${c.view.headline} ${c.view.detail} ${c.html}`).not.toContain("provider_unavailable");
  });
});
