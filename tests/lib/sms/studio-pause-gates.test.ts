import { beforeEach, describe, expect, it, vi } from "vitest";

// HON-93 / 0427 + #1998 (Privacy addendum D.1): an operator pause stops EVERY text a studio could cause, not only the ones that resolve
// its sender. The Verify code (waitlist mobile verification, and the re-consent code built on it) and the provisioning or adoption test
// text both refuse a paused studio BEFORE any provider call or claim. The pause is read from the database (studio_sms_pause_state); a
// read that fails counts as paused (fail closed). The other unit files run with the pause read open (tests/setup/sms-studio-pause-open.ts);
// this file un-mocks it.
vi.unmock("@/lib/sms/studio-pause");

const pause: { answer: { data: unknown; error: unknown } | "throw"; calls: string[] } = { answer: { data: { paused: false }, error: null }, calls: [] };
vi.mock("@/lib/supabase/admin-server", () => ({
  createAdminClient: () => ({
    rpc: (fn: string, args: { p_studio_id: string }) => {
      pause.calls.push(`${fn}:${args.p_studio_id}`);
      if (pause.answer === "throw") throw new Error("down");
      return Promise.resolve(pause.answer);
    },
  }),
}));
vi.mock("@/lib/rate-limit/public", () => ({
  limitMobileVerificationIp: () => Promise.resolve({ allowed: true }),
  limitMobileVerificationEntry: () => Promise.resolve({ allowed: true }),
}));

import { studioSmsPaused, STUDIO_SMS_PAUSED } from "@/lib/sms/studio-pause";
import { runStartMobileVerification } from "@/lib/waitlist/mobile-verification-flow";
import { adoptExistingStudioSmsSender } from "@/lib/sms/adoption";
import { provisionStudioSmsSender } from "@/lib/sms/provisioning";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { InMemoryProvisioningStore } from "./helpers/in-memory-provisioning-store";

const STUDIO = "44444444-4444-4444-8444-444444444444";
const OWNER = "user-owner";
const NUMBER = "+14165550100";
const MG = "MG" + "b".repeat(32);
const INBOUND = "https://hone.care/api/twilio/inbound-sms";
const STATUS = "https://hone.care/api/twilio/message-status";

const PAUSED = { data: { paused: true, actor: "ops", reason: "complaint", since: "2026-12-06T00:00:00Z" }, error: null };
const NOT_PAUSED = { data: { paused: false, actor: null, reason: null, since: null }, error: null };
const FAILS: Array<[string, typeof pause.answer]> = [
  ["an RPC error", { data: null, error: { message: "x" } }],
  ["an unrecognised answer", { data: { paused: "yes" }, error: null }],
  ["a throw", "throw"],
];

beforeEach(() => {
  pause.answer = NOT_PAUSED;
  pause.calls = [];
});

describe("studioSmsPaused reads 0427's state and fails closed", () => {
  it("paused and not paused", async () => {
    pause.answer = PAUSED;
    expect(await studioSmsPaused(STUDIO)).toBe(true);
    pause.answer = NOT_PAUSED;
    expect(await studioSmsPaused(STUDIO)).toBe(false);
    expect(pause.calls).toEqual([`studio_sms_pause_state:${STUDIO}`, `studio_sms_pause_state:${STUDIO}`]);
  });
  for (const [label, answer] of FAILS) {
    it(`${label} counts as paused`, async () => {
      pause.answer = answer;
      expect(await studioSmsPaused(STUDIO)).toBe(true);
    });
  }
});

describe("a Verify code is never sent for a paused studio", () => {
  const starts: string[] = [];
  const provider = {
    start: async (d: { e164: string }) => (starts.push(d.e164), "started" as const),
    check: async () => "approved" as const,
  };
  const run = () =>
    runStartMobileVerification(
      { capability: "cap", studioId: STUDIO },
      async () => ({ entryId: "entry-1", studioId: STUDIO, storedPhone: "+16045550199" }),
      new Headers(),
      provider as never,
    );

  it("paused: no provider call, and the caller sees the same coarse refusal as any other", async () => {
    starts.length = 0;
    pause.answer = PAUSED;
    expect(await run()).toEqual({ ok: false, code: "not_proved" });
    expect(starts).toEqual([]);
  });
  it("a failed pause read: no provider call", async () => {
    starts.length = 0;
    pause.answer = FAILS[0]![1];
    expect(await run()).toEqual({ ok: false, code: "not_proved" });
    expect(starts).toEqual([]);
  });
  it("not paused: the code is sent", async () => {
    starts.length = 0;
    expect(await run()).toEqual({ ok: true });
    expect(starts).toHaveLength(1);
  });
});

describe("the provisioning and adoption test text: a paused studio is refused before the claim", () => {
  let provider: FakeSmsProvisioningProvider;
  let store: InMemoryProvisioningStore;
  beforeEach(() => {
    provider = new FakeSmsProvisioningProvider({
      preOwnedNumbers: { [NUMBER]: "PN" + "a".repeat(32) },
      accountServices: [{ sid: MG, numbers: [NUMBER], inboundUrl: INBOUND, statusUrl: STATUS }],
    });
    store = new InMemoryProvisioningStore([{ userId: OWNER, studioId: STUDIO, role: "owner" }]);
  });
  const adopt = () =>
    adoptExistingStudioSmsSender({
      store, provider, studioId: STUDIO, actorUserId: OWNER, country: "CA", phoneNumber: NUMBER, messagingServiceSid: MG,
      requiredInboundWebhookUrl: INBOUND, requiredStatusCallbackUrl: STATUS, testDestination: "+14165559999", testBody: "Hone adoption test.",
    });
  const provision = () =>
    provisionStudioSmsSender({
      store, provider, studioId: STUDIO, actorUserId: OWNER, country: "CA", areaCode: "416", phoneNumber: "+14165550777",
      inboundWebhookUrl: INBOUND, statusCallbackUrl: STATUS, testDestination: "+14165559999", serviceLabel: "Studio", testBody: "Hone provisioning test.",
    });
  const untouched = () => {
    for (const [name, n] of Object.entries(provider.calls)) expect(n, name).toBe(0);
    expect(store.live(STUDIO), "no claim was opened").toBeFalsy();
  };

  for (const [label, answer] of [["paused", PAUSED], ...FAILS] as Array<[string, typeof pause.answer]>) {
    it(`adopt, ${label}: refused, no claim, no provider call`, async () => {
      pause.answer = answer;
      expect(await adopt()).toEqual({ ok: false, result: "refused", reason: STUDIO_SMS_PAUSED });
      untouched();
    });
    it(`provision, ${label}: refused, nothing bought, no test text`, async () => {
      pause.answer = answer;
      expect(await provision()).toEqual({ ok: false, result: "refused", reason: STUDIO_SMS_PAUSED });
      untouched();
    });
  }

  it("not paused: adoption and provisioning each send their one test text", async () => {
    expect(await adopt()).toMatchObject({ ok: true, result: "adopted" });
    expect(await provision()).toMatchObject({ ok: false });
    expect(provider.calls.testSend).toBe(1);
  });
});
