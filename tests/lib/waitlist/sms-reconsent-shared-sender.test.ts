import { beforeEach, describe, expect, it, vi } from "vitest";
import { LEGACY, US_STUDIO_ACCOUNT } from "@/tests/fixtures/twilio-accounts";

const resolution = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/sms/studio-sender", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/sms/studio-sender")>();
  return { ...real, resolveStudioSmsSender: async () => resolution.current };
});
import { loadWaitlistReconsent, offerWaitlistReconsentLink } from "@/lib/waitlist/sms-reconsent";
import { generateWaitlistReconsentToken } from "@/lib/sms/waitlist-reconsent-token";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";

const STUDIO = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const STORED = "(604) 555-0199";
const E164 = "+16045550199";
const NOW = new Date("2026-12-06T12:00:00Z");
const db = {
  rpc(fn: string, args: Record<string, unknown> = {}) {
    if (fn === "client_sms_scope" && args.p_studio_id === STUDIO) return Promise.resolve({ data: "ordinary", error: null });
    if (fn === "waitlist_sms_reconsent_entry") {
      const hit = args.p_studio_id === STUDIO;
      return Promise.resolve({ data: hit ? [{ entry_id: ENTRY, phone: STORED, sms_consent: true }] : [], error: null });
    }
    if (fn === "waitlist_sms_reconsent_state") return Promise.resolve({ data: { paused: false, nonce_used: false, email_only: false }, error: null });
    if (fn === "studio_sms_display_name") return Promise.resolve({ data: null, error: null });
    return Promise.resolve({ data: null, error: { message: fn } });
  },
};
const readStudio = async (id: string) => (id === STUDIO ? { id, name: "Glow Studio" } : null);
const token = () => generateWaitlistReconsentToken({ studioId: STUDIO, entryId: ENTRY, phoneE164: E164, issuedAt: NOW });
const SHARED = { ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: "+16045550100" };
const OWN = { ok: true, source: "studio", account: LEGACY, messagingServiceSid: `MG${"1".repeat(32)}`, senderE164: "+16045550142" };

const US_OWN = { ...OWN, account: US_STUDIO_ACCOUNT, senderE164: "+18445550123" };

beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
  process.env.APP_ORIGIN = "https://app.example.test";
  Object.assign(process.env, SMS_HASH_TEST_ENV);
});

describe("review: 0428 records a choice only for a studio's own number, so the shared sender offers neither link nor page", () => {
  it("a studio texting from the shared number gets no link in its email and a dead page", async () => {
    resolution.current = SHARED;
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toBeNull();
    expect(await loadWaitlistReconsent(db, readStudio, token(), NOW)).toEqual({ state: "unavailable" });
  });
  it("control: the same studio with its own approved number gets the page", async () => {
    resolution.current = OWN;
    expect(await loadWaitlistReconsent(db, readStudio, token(), NOW)).toMatchObject({ state: "ready", senderNumber: "(604) 555-0142" });
  });
});

describe("codes leave the Canadian account only, so a US studio's clients are offered neither link nor page", () => {
  it("its waitlist emails carry no link", async () => {
    resolution.current = US_OWN;
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toBeNull();
    resolution.current = OWN;
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toContain("/waitlist-texts/");
  });
  it("the page cannot be used, even from a link sent earlier", async () => {
    resolution.current = US_OWN;
    expect(await loadWaitlistReconsent(db, readStudio, token(), NOW)).toEqual({ state: "unavailable" });
  });
});
