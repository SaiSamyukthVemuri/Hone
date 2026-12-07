import { beforeEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { pickerSearch, pickerSelect, type PickerContext } from "@/lib/sms/sender-picker";
import { FakeSmsProvisioningProvider, type FakeProviderScript } from "@/lib/sms/provider/fake-provider";
import { pickerVisibility } from "@/lib/sms/sender-picker-copy";
import { presentSenderStatus, senderApproval, type SenderApproval, type StudioSmsSenderState } from "@/lib/sms/sender-status";
import { checkOwnerTestVerification, startOwnerTestVerification } from "@/lib/sms/test-phone-verification";
import { InMemoryProvisioningStore, type Row } from "./helpers/in-memory-provisioning-store";
import { InMemoryTestVerificationStore } from "./helpers/in-memory-test-verification-store";
import { InMemoryOwnerConsentRecorder } from "./helpers/in-memory-owner-consent-recorder";

// THE OWNER NUMBER FLOW, END TO END, IN TEST MODE (HON-93, Sam 7 Dec item 1): search, choose, provision through the FAKE provider and
// the in-memory 0191 store, then the status card the owner sees, rendered for real, through every approval state and the provider error
// states. No live provider, no network: HONE_SMS_PROVISIONING_FAKE=allow on a non-production deployment is the only provider allowed.

const { renderToStaticMarkup } = await import("react-dom/server");
const { createElement } = await import("react");
const { SmsSenderStatusCard } = await import("@/app/(app)/settings/integrations/SmsSenderStatusCard");

const STUDIO = "studio-a";
const OWNER = "user-owner-a";
const BASE = "https://twin.example.test";
const ENV = {
  TWILIO_WEBHOOK_BASE_URL: BASE,
  HONE_SMS_PROVISIONING_FAKE: "allow",
  HONE_SMS_SENDER_COST_PAYER: "studio",
  SMS_PHONE_HASH_KEYS: JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") }),
  SMS_PHONE_HASH_ACTIVE_KEY: "k1",
};
const OWNER_PHONE = "+14165559999"; // synthetic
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
});

async function verified(): Promise<string> {
  verifications.advance(3601);
  const started = await startOwnerTestVerification({ store: verifications, provider: APPROVING_VERIFY, studioMaySend: () => true, env: ENV, studioId: STUDIO, ownerUserId: OWNER, phone: OWNER_PHONE });
  if (!started.ok) throw new Error(started.reason);
  const checked = await checkOwnerTestVerification({ store: verifications, env: ENV, studioId: STUDIO, ownerUserId: OWNER, verificationId: started.verificationId, phone: OWNER_PHONE, code: "123456", provider: APPROVING_VERIFY });
  if (!checked.ok) throw new Error(checked.reason);
  return started.verificationId;
}

/** What the owner's session read returns for the row (0191's owner-readable columns). */
function asState(row: Row): StudioSmsSenderState {
  return {
    id: row.id,
    studio_id: row.studioId,
    provider: "twilio",
    status: row.status,
    country: "US",
    requested_area_code: "212",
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

const card = (row: Row | undefined, approval: SenderApproval = "unknown") => {
  const view = presentSenderStatus({ ok: true, sender: row ? asState(row) : null }, approval);
  return { view, html: renderToStaticMarkup(createElement(SmsSenderStatusCard, { view }) as ReactNode), picker: pickerVisibility(view.tone) };
};

async function chooseAndProvision(script: FakeProviderScript = {}) {
  const provider = new FakeSmsProvisioningProvider(script);
  const found = await pickerSearch(ctx(provider), { country: "US", areaCode: "212" });
  return { provider, found, select: async (phoneNumber: string) => pickerSelect(ctx(provider), { country: "US", areaCode: "212", phoneNumber, testDestination: OWNER_PHONE, testVerificationId: await verified(), identity: IDENTITY, consent: CONSENT }) };
}

describe("before anything: no sender, the picker is offered, and the card does not say setup is unavailable", () => {
  it("no sender: 'No sender configured', picker shown", () => {
    const c = card(undefined);
    expect(c.html).toContain("No sender configured");
    expect(c.picker).toBe("picker");
    expect(c.html).not.toMatch(/not available in Hone yet/i);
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

    // 0423 has no verified campaign for it yet: pending.
    const pending = card(row, senderApproval({ ok: false, reason: "no_active_sender" }, chosen, "pending"));
    expect(pending.html).toContain("Waiting for carrier approval");
    expect(pending.html).toContain(chosen);
    expect(pending.picker).toBe("already_has_sender"); // one number per studio: no second picker

    // The carrier approves: 0423 resolves this exact number.
    const approved = card(row, senderApproval({ ok: true, messagingServiceSid: `MG${"a".repeat(32)}`, senderE164: chosen }, chosen, "verified"));
    expect(approved.html).toContain("Sender approved");

    // The carrier rejects or suspends the registration: said so, routed to support, still no second picker.
    for (const [campaign, headline] of [["failed", "Carrier registration not approved"], ["suspended", "Texting suspended by the carrier"]] as const) {
      const c = card(row, senderApproval({ ok: false, reason: "no_active_sender" }, chosen, campaign));
      expect(c.html).toContain(headline);
      expect(c.html).toContain('data-testid="sms-sender-support"');
      expect(c.picker).toBe("already_has_sender");
    }

    // Approval could not be read: no claim either way, and no support line.
    const unknown = card(row, senderApproval({ ok: false, reason: "read_failed" }, chosen, "failed"));
    expect(unknown.html).toContain("could not be read");
    expect(unknown.html).not.toContain('data-testid="sms-sender-support"');
    expect(pending.html).not.toContain('data-testid="sms-sender-support"');
    expect(approved.html).not.toContain('data-testid="sms-sender-support"');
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
  ] as const)("%s fails: not activated, and the card reports the stored reason instead of a live number", async (_label, script) => {
    const flow = await chooseAndProvision(script as FakeProviderScript);
    const chosen = (flow.found as { ok: true; candidates: Array<{ phoneNumber: string }> }).candidates[0]!.phoneNumber;
    const out = await flow.select(chosen);
    expect(out.ok).toBe(false);
    const row = store.live(STUDIO);
    expect(row?.status).not.toBe("active");
    const c = card(row);
    expect(c.html).not.toContain("Sender approved");
    expect(c.html).not.toContain("Waiting for carrier approval");
    // Parked in 0191's `error` state with the provider's reason; the card shows that reason verbatim and lets the owner try again.
    expect(out).toMatchObject({ ok: false, result: "failed", reason: "provider_unavailable", retryable: true, parked: true });
    expect(row?.status).toBe("error");
    expect(row?.lastErrorCode).toBe("provider_unavailable");
    expect(c.view.tone).toBe("attention");
    expect(c.view.recovery).toBe("retry");
    expect(c.html).toContain('<code data-testid="sms-sender-error-code">provider_unavailable</code>');
  });
});
