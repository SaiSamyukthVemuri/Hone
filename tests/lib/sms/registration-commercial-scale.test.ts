import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SWEEP_BUDGET_MS, syncCampaignBindings } from "@/lib/sms/campaign-binding-sync";
import { PROVIDER_REQUEST_TIMEOUT_MS, providerError, type CampaignStatusReader, type TollfreeVerificationReading } from "@/lib/sms/provider/types";
import { senderApproval, verificationForSender } from "@/lib/sms/sender-status";
import { formAccess, openTollFreeForm } from "@/lib/sms/toll-free-form";
import type { TwilioAccount } from "@/lib/sms/twilio-account";
import { usOwnerAccess } from "@/lib/sms/us-texting-access";
import type { UsTextingEntitlement } from "@/lib/sms/us-texting-entitlement";
import { HONE_OPEN_ENV } from "@/tests/fixtures/twilio-accounts";

vi.unmock("@/lib/sms/sender-account-read");
vi.unmock("@/lib/sms/studio-allowlist");

const notices = vi.hoisted(() => ({
  ready: vi.fn(async () => "told"),
  resumed: vi.fn(async () => ({ readError: null })),
  news: vi.fn(),
  alert: vi.fn(),
}));
vi.mock("@/lib/ops/alerts", () => ({ recordOpsAlert: notices.alert }));
vi.mock("@/lib/sms/texting-ready-notice", () => ({
  notifyTextingReady: notices.ready,
  notifySendingOpened: notices.resumed,
  notifyVerificationNews: notices.news,
}));

const epoch = Date.parse("2030-01-03T08:00:00Z");
const interval = 10 * 60_000;
const form = { TWILIO_HONE_NOTIFICATION_EMAIL: "registration@example.test" };
const tick = (elapsed: number) => vi.setSystemTime(Date.now() + elapsed);
const uuid = (n: number) => "10000000-0000-4000-8000-" + n.toString().padStart(12, "0");

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(epoch);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("No external requests")));
  for (const [k, v] of Object.entries({ ...HONE_OPEN_ENV, ...form })) vi.stubEnv(k, v);
  vi.stubEnv("TWILIO_ACCOUNT_SID", undefined);
  vi.stubEnv("HONE_SMS_OWN_NUMBER_STUDIOS", undefined);
});

afterEach(() => {
  const request = globalThis.fetch;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(request).not.toHaveBeenCalled();
});

function studio(i: number) {
  const sid = (i + 1).toString(16).padStart(32, "0");
  const phone = "+1" + ["833", "844", "855"][Math.floor(i / 100)] + "55501" + String(i % 100).padStart(2, "0");
  const sender = { id: uuid(i + 1001), status: "awaiting_verification", phone_number: phone, messaging_service_sid: "MG" + sid };
  const registration = {
    sender_id: sender.id, phone_number: phone, kind: "toll_free_verification", status: "pending",
    missing_information: null as string | null, provider_reference: "HH" + sid,
    updated_at: new Date(epoch - 60_000).toISOString(),
  };
  const answer: TollfreeVerificationReading = {
    verificationSid: registration.provider_reference, status: "TWILIO_APPROVED", editAllowed: false,
    editExpiration: null, errorCodes: [], numberOwned: true,
  };
  return {
    id: uuid(i + 1), owner: uuid(i + 2001), account: { owner: "hone", accountSid: "AC" + sid } as const,
    sender, registration, answer, stopped: false, timedOut: false, locked: false,
    decision: (i % 2 ? "sponsored" : "paid") as UsTextingEntitlement,
    attempted: null as number | null,
    onRead: undefined as (() => void) | undefined,
    state: () => ({ senders: [{ ...sender }], registrations: [{ ...registration }], campaign_bindings: [] }),
  };
}

type Studio = ReturnType<typeof studio>;

function fixture(count: number, elapsed = 50) {
  const studios = Array.from({ length: count }, (_, i) => studio(i));
  const reads: string[] = [];
  const claims: string[] = [];
  const launches: string[] = [];
  const gates: Array<[string, string]> = [];
  let revisions = 0;
  const success = (data: unknown) => ({ data, error: null });

  function claim(waiting: boolean) {
    const rows = studios.filter(({ sender, registration, attempted }) => {
      if (!waiting) return sender.status === "active" || sender.status === "awaiting_verification";
      return sender.status === "awaiting_verification" &&
        (attempted === null || attempted < Date.now() - 9 * 60_000) &&
        (["pending", "approved"].includes(registration.status) ||
         (registration.status === "requires_information" && Date.parse(registration.updated_at) > Date.now() - 30 * 86_400_000));
    });
    rows.sort((a, b) => (a.attempted ?? -1) - (b.attempted ?? -1) || a.id.localeCompare(b.id));
    const first = rows[0];
    if (!first) return success([]);
    first.attempted = Date.now();
    claims.push(first.id);
    return success([{ studio_id: first.id }]);
  }

  const admin = {
    async rpc(fn: string, a: Record<string, unknown>) {
      if (fn === "studio_sms_waiting_sweep_batch" || fn === "studio_sms_campaign_sweep_batch") {
        expect(a).toEqual({ p_limit: 1 });
        return claim(fn === "studio_sms_waiting_sweep_batch");
      }
      const s = studios.find((r) => r.id === a.p_studio_id);
      if (!s) throw new Error("Unbound studio");
      if (fn === "studio_sms_sender_account") {
        if (a.p_phone_number !== null && a.p_phone_number !== s.sender.phone_number) return success([]);
        return success([{
          studio_id: s.id, account_owner: "hone", account_country: "US", account_sid: s.account.accountSid,
          account_state: s.stopped ? "suspended" : "active",
        }]);
      }
      if (fn === "get_live_studio_sms_sender_registration_state") return success(s.state());
      if (fn === "us_texting_entitlement") {
        const stage = String(a.p_stage);
        if (a.p_owner_user_id !== (["send", "status"].includes(stage) ? null : s.owner)) return success("not_owner");
        gates.push([s.id, stage]);
        return success(s.decision);
      }
      if (a.p_expected_sender_id !== s.sender.id || a.p_expected_phone !== s.sender.phone_number) {
        return success(fn === "record_studio_sms_sender_registration" ? [{ result: "sender_changed" }] : "sender_changed");
      }
      if (fn === "record_studio_sms_sender_registration") {
        if (a.p_expected_updated_at !== s.registration.updated_at) return success([{ result: "stale_record" }]);
        Object.assign(s.registration, {
          status: a.p_status, missing_information: a.p_missing, provider_reference: a.p_provider_reference,
          updated_at: new Date(Date.now() + ++revisions).toISOString(),
        });
        return success([{ result: "recorded" }]);
      }
      if (fn === "activate_verified_studio_sms_sender") {
        launches.push(s.id);
        if (s.locked) return success("launch_held");
        if (s.registration.status !== "approved") throw new Error("No approval");
        s.sender.status = "active";
        return success("activated");
      }
      throw new Error("Unexpected RPC " + fn);
    },
  } as unknown as SupabaseClient;

  function readerFor(account: TwilioAccount): CampaignStatusReader {
    const s = studios.find((r) => account.owner === "hone" && account.accountSid === r.account.accountSid);
    if (!s || s.stopped) throw new Error("Wrong account");
    return {
      async readCampaignStatus() { throw new Error("No A2P binding"); },
      async readTollfreeVerification(input) {
        expect(input.phoneNumber).toBe(s.sender.phone_number);
        reads.push(s.id);
        tick(s.timedOut ? PROVIDER_REQUEST_TIMEOUT_MS : elapsed);
        if (s.timedOut) return providerError("provider_timeout", true);
        s.onRead?.();
        return { ok: true, verification: { ...s.answer } };
      },
    };
  }
  const sweep = (onlyWaiting = true) => syncCampaignBindings({ admin, readerFor, onlyWaiting });
  return { admin, readerFor, studios, claims, reads, launches, gates, sweep };
}

function ownerStatus(s: Studio) {
  const approval = verificationForSender(s.state(), s.sender.phone_number);
  return senderApproval({ ok: false, reason: "no_active_sender" }, s.sender.phone_number, approval?.status);
}

describe("commercial US studios sharing a registration sweep", () => {
  it("binds paid and sponsored approvals to 100 distinct senders, leaving owners with the right status", async () => {
    const f = fixture(100);
    const [pending, edit, rejected, suspended, stopped] = f.studios;
    pending.answer.status = "IN_REVIEW";
    Object.assign(edit.answer, { status: "TWILIO_REJECTED", editAllowed: true, errorCodes: [30498] });
    Object.assign(rejected.answer, { status: "TWILIO_REJECTED", errorCodes: [30447] });
    suspended.answer.numberOwned = false;
    stopped.stopped = true;
    const healthy = f.studios.slice(5).map((s) => s.id);
    expect(await f.sweep()).toMatchObject({ checked: 100, recorded: 99, skipped: 1, failed: 0, refused: 0, stopped_early: false });
    expect(f.reads).toEqual(f.studios.filter((s) => !s.stopped).map((s) => s.id));
    expect(f.launches).toEqual(healthy);
    expect(f.gates).toEqual([[edit.id, "status"], [rejected.id, "status"], ...healthy.map((id) => [id, "send"])]);
    expect(notices.ready).toHaveBeenCalledTimes(95);
    expect([pending, edit, rejected, suspended, stopped].map(ownerStatus))
      .toEqual(["pending", "needs_changes", "rejected", "suspended", "pending"]);
    expect(formAccess(edit.state(), rejected.sender.phone_number, new Date())).toBe("unreadable");
    expect(formAccess(rejected.state(), rejected.sender.phone_number, new Date())).toBe("with_hone");
    expect(formAccess(edit.state(), edit.sender.phone_number, new Date())).toBe("correction");
    expect(verificationForSender(edit.state(), edit.sender.phone_number)?.reason).toContain("30498");
    expect(await f.sweep()).toMatchObject({ checked: 0 });
    vi.setSystemTime(epoch + interval);
    pending.answer.status = "TWILIO_APPROVED";
    expect(await f.sweep()).toMatchObject({ checked: 3, recorded: 2, skipped: 1 });
    expect(f.launches.slice(95)).toEqual([pending.id]);
    expect(notices.news).toHaveBeenCalledTimes(3);
  });

  it("charges a repeated timeout to that studio alone and leaves 100 others first next run", async () => {
    const f = fixture(101);
    const [slow, ...others] = f.studios;
    slow.timedOut = true;
    const ids = others.map((s) => s.id);
    expect(await f.sweep()).toMatchObject({ checked: 1, failed: 1, skipped: 0, stopped_early: true });
    expect(f.claims).toEqual([slow.id]);
    expect(f.reads).toEqual([slow.id]);
    expect(Date.now() - epoch).toBe(PROVIDER_REQUEST_TIMEOUT_MS);
    vi.setSystemTime(epoch + interval);
    expect(await f.sweep()).toMatchObject({ checked: 101, recorded: 100, failed: 1, skipped: 0, stopped_early: true });
    expect(f.reads).toEqual([slow.id, ...ids, slow.id]);
    expect(f.launches).toEqual(ids);
    expect(slow.sender.status).toBe("awaiting_verification");
    vi.setSystemTime(epoch + 2 * interval);
    slow.timedOut = false;
    expect(await f.sweep()).toMatchObject({ checked: 1, recorded: 1, failed: 0 });
    expect(f.launches).toEqual([...ids, slow.id]);
  });

  it.each([
    { count: 100, elapsed: 250, first: 80, cutOff: true },
    { count: 201, elapsed: 50, first: 200, cutOff: false },
  ])("retains the time and count bounds with $count studios at $elapsed ms each", async ({ count, elapsed, first, cutOff }) => {
    const f = fixture(count, elapsed);
    expect(SWEEP_BUDGET_MS).toBe(20_000);
    expect(await f.sweep()).toMatchObject({ checked: first, recorded: first, failed: 0, stopped_early: cutOff });
    expect(Date.now() - epoch).toBe(first * elapsed);
    expect(f.claims).toEqual(f.studios.slice(0, first).map((s) => s.id));
    vi.setSystemTime(epoch + interval);
    expect(await f.sweep()).toMatchObject({ checked: count - first, recorded: count - first, failed: 0 });
    expect(f.launches).toEqual(f.studios.map((s) => s.id));
  });

  it("retains late approvals without applying revoked choices or overwriting a newer registration", async () => {
    const f = fixture(6);
    const [cancelled, revoked, held, stale, unreadable, live] = f.studios;
    cancelled.onRead = () => { cancelled.decision = "no_plan"; };
    revoked.onRead = () => { revoked.decision = "sponsor_revoked"; };
    held.locked = true;
    stale.onRead = () => {
      stale.registration.updated_at = new Date().toISOString();
      stale.registration.status = "rejected";
    };
    unreadable.decision = "unreadable";
    expect(await f.sweep()).toMatchObject({ checked: 6, recorded: 5, refused: 1, failed: 0 });
    expect(f.launches).toEqual([held.id, live.id]);
    expect(stale.registration.status).toBe("rejected");
    for (const s of [cancelled, revoked, held, unreadable]) {
      expect(s.registration.status).toBe("approved");
      expect(s.sender.status).toBe("awaiting_verification");
    }
    expect(notices.ready).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ studioId: live.id }));
    expect(notices.news).toHaveBeenCalledWith(expect.objectContaining({ studioId: unreadable.id, news: { kind: "approved_checking" } }));
    expect(notices.news).toHaveBeenCalledTimes(4);
    vi.setSystemTime(epoch + interval);
    held.locked = false;
    expect(await f.sweep()).toMatchObject({ checked: 4, recorded: 4, refused: 0 });
    expect(f.launches).toEqual([held.id, live.id, held.id]);
    expect(held.sender.status).toBe("active");
    expect(notices.resumed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ studioId: held.id }));
    expect(notices.news).toHaveBeenCalledTimes(4);
  });
});

describe("owner correction after a scheduled decision", () => {
  it("isolates a 409, a revoked sponsor, an ongoing review and a throttled owner from a healthy correction", async () => {
    const f = fixture(5);
    const [closed, revoked, pending, limited, safe] = f.studios;
    for (const s of f.studios) {
      Object.assign(s.answer, { status: "TWILIO_REJECTED", editAllowed: true, errorCodes: [30498] });
    }
    pending.answer.status = "IN_REVIEW";
    expect(await f.sweep()).toMatchObject({ checked: 5, recorded: 5 });
    const attempts: string[] = [];
    async function open(s: Studio) {
      const offer = await usOwnerAccess(f.admin, s.id, s.owner, "correction");
      if (offer.kind !== "managed") throw new Error("Missing owner approval");
      return openTollFreeForm({
        admin: f.admin, actor: { role: "owner", studioId: s.id }, sender: s.sender, access: offer.access,
        reader: { provider: f.readerFor(s.account), account: s.account }, businessType: "sole_proprietor", env: form,
        approvedCustomerProfileSid: async () => null,
        rateLimit: async () => s === limited ? { allowed: false, retryAfterSeconds: 60 } : { allowed: true },
        starter: {
          async startTollfreeInquiry(request) {
            expect(request.phoneNumber).toBe(s.sender.phone_number);
            expect(request.businessType).toBeNull();
            attempts.push(s.id);
            if (s === closed) return { ok: false, code: "tollfree_request_closed", retryable: false };
            return { ok: true, session: { inquiryId: "fixture", sessionToken: "fixture", registrationId: null } };
          },
        },
      });
    }
    const before = f.reads.length;
    expect(await open(limited)).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(f.reads).toHaveLength(before);
    revoked.onRead = () => { revoked.decision = "sponsor_revoked"; };
    expect(await open(revoked)).toMatchObject({ ok: false, reason: "no_paid_plan" });
    expect(await open(pending)).toMatchObject({ ok: false, reason: "in_review" });
    expect(await open(closed)).toMatchObject({ ok: false, reason: "with_hone" });
    expect(await open(closed)).toMatchObject({ ok: false, reason: "with_hone" });
    expect(await open(safe)).toMatchObject({ ok: true });
    expect(attempts).toEqual([closed.id, safe.id]);
    expect(f.launches).toEqual([]);
  });
});
