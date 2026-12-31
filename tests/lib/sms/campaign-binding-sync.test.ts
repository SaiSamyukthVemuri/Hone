import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FakeSmsProvisioningProvider } from "@/lib/sms/provider/fake-provider";
import { HONE_OPEN_ENV, LEGACY } from "../../fixtures/twilio-accounts";
import { withNoProviderStop } from "@/tests/lib/sms/helpers/twilio-stop-read";
vi.mock("@/lib/sms/studio-country", () => ({ readStudioSmsCountry: async () => "US" }));
const alerts: Array<Record<string, unknown>> = [];
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (a: Record<string, unknown>) => {
    alerts.push(a);
    return Promise.resolve();
  },
}));
const notices: Array<Record<string, unknown>> = [];
vi.mock("@/lib/notifications/practitioner-notifications", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  recordPractitionerNotificationAndWait: (n: Record<string, unknown>) => {
    notices.push(n);
    return Promise.resolve();
  },
}));
const { mapCampaignStatus, syncStudioCampaignBinding, syncCampaignBindings } = await import("@/lib/sms/campaign-binding-sync");
const { sendBookingConfirmationSmsToClient } = await import("@/lib/sms/send-appointment");
const STUDIO = "11111111-1111-4111-8111-111111111111";
const SENDER_ID = "22222222-2222-4222-8222-222222222222";
const PHONE = "+12125550123";
const MG = `MG${"a".repeat(32)}`;
const QE = `QE${"b".repeat(32)}`;
const T1 = "2026-12-01T00:00:00+00:00";
type Binding = { sender_id: string; phone_number: string; messaging_service_sid: string; campaign_sid: string | null; campaign_status: string; checked_at: string };
type Sender = { id: string; status: string; phone_number: string | null; messaging_service_sid: string | null };
function db(init: { senders?: Sender[]; binding?: Binding | null; stateFails?: boolean; writeFails?: boolean; ownNumberKeyword?: boolean } = {}) {
  const senders: Sender[] = init.senders ?? [{ id: SENDER_ID, status: "active", phone_number: PHONE, messaging_service_sid: MG }];
  let binding: Binding | null = init.binding ?? null;
  const writes: Array<Record<string, unknown>> = [];
  let clock = 0;
  const admin = {
    rpc(fn: string, args: Record<string, unknown> = {}) {
      if (fn === "client_sms_scope" && args.p_studio_id === STUDIO) return Promise.resolve({ data: "ordinary", error: null });
      if (fn === "get_live_studio_sms_sender_registration_state") {
        if (init.stateFails) return Promise.resolve({ data: null, error: { code: "08006" } });
        return Promise.resolve({
          data: { senders: senders.map((s) => ({ ...s, studio_id: STUDIO })), registrations: [], campaign_bindings: binding ? [{ ...binding, studio_id: STUDIO }] : [] },
          error: null,
        });
      }
      if (fn === "record_studio_sms_campaign_binding") {
        writes.push(args);
        if (init.writeFails) return Promise.resolve({ data: null, error: { code: "08006" } });
        const s = senders.find((x) => x.id === args.p_expected_sender_id && x.status !== "released");
        if (!s) return Promise.resolve({ data: [{ result: "no_live_sender", binding_id: null }], error: null });
        if (s.phone_number !== args.p_expected_phone) return Promise.resolve({ data: [{ result: "sender_changed", binding_id: null }], error: null });
        if ((binding?.checked_at ?? null) !== args.p_expected_checked_at) return Promise.resolve({ data: [{ result: "binding_changed", binding_id: null }], error: null });
        binding = {
          sender_id: s.id,
          phone_number: String(args.p_expected_phone),
          messaging_service_sid: String(args.p_messaging_service_sid),
          campaign_sid: (args.p_campaign_sid as string | null) ?? null,
          campaign_status: String(args.p_campaign_status),
          checked_at: `2026-12-0${2 + clock++}T00:00:00+00:00`,
        };
        return Promise.resolve({ data: [{ result: "recorded", binding_id: "b1" }], error: null });
      }
      if (fn === "resolve_approved_studio_sms_sender") {
        const rows = senders
          .filter((s) => s.status === "active" && binding?.sender_id === s.id && binding.campaign_status === "verified" && binding.phone_number === s.phone_number && binding.messaging_service_sid === s.messaging_service_sid)
          .map((s) => ({ messaging_service_sid: s.messaging_service_sid, phone_number: s.phone_number }));
        return Promise.resolve({ data: rows, error: null });
      }
      if (fn === "studio_sms_campaign_sweep_batch") {
        return Promise.resolve({ data: senders.some((x) => x.status === "active") ? [{ studio_id: STUDIO }] : [], error: null });
      }
      if (fn === "sms_client_consent_version") return Promise.resolve({ data: "appointment_sms_consent_v2", error: null });
      if (fn === "sms_send_permission_facts") {
        return Promise.resolve({ data: { phone: "+16475550123", purposes: ["appointment_confirmations", "appointment_reminders"], unworded_consent: false, keywords: [] }, error: null });
      }
      if (fn === "waitlist_prospect_suppression_candidates") return noOptOuts();
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      if (fn === "sms_legacy_stop_sender") return Promise.resolve({ data: { sender: null }, error: null });
      if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null });
      if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: init.ownNumberKeyword === true, error: null });
      return Promise.resolve({ data: fn !== "sms_destination_blocked", error: null });
    },
    from(table: string) {
      if (table === "clients") return noOptOuts();
      throw new Error(`no direct table read (${table})`);
    },
  } as unknown as SupabaseClient;
  return { admin, writes, binding: () => binding };
}
function noOptOuts() {
  const q = { select: () => q, not: () => q, gt: () => q, order: () => q, limit: () => Promise.resolve({ data: [], error: null }) };
  return q;
}
let provider: FakeSmsProvisioningProvider;
beforeEach(() => {
  alerts.length = 0;
  notices.length = 0;
  provider = new FakeSmsProvisioningProvider({ campaigns: { [MG]: { campaignSid: QE, status: "VERIFIED" } } });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("status mapping to 0229's vocabulary", () => {
  it.each([
    ["VERIFIED", "verified"],
    ["verified", "verified"],
    ["PENDING", "pending"],
    ["IN_PROGRESS", "in_progress"],
    ["FAILED", "failed"],
    ["SUSPENDED", "suspended"],
    ["EXPIRED", "unrecognized"],
    ["", "unrecognized"],
    [null, "unrecognized"],
  ])("%s -> %s", (twilio, ours) => {
    expect(mapCampaignStatus({ campaignSid: QE, status: twilio })).toEqual({ ok: true, campaignSid: QE, status: ours });
  });
  it("no campaign on the service is 'none' with no campaign sid, whatever status came with it", () => {
    expect(mapCampaignStatus({ campaignSid: null, status: "VERIFIED" })).toEqual({ ok: true, campaignSid: null, status: "none" });
  });
  it("a campaign sid 0229 would not accept is unparseable, never mapped", () => {
    expect(mapCampaignStatus({ campaignSid: "QE123", status: "VERIFIED" })).toEqual({ ok: false });
  });
  it("only VERIFIED (any case) ever maps to verified", () => {
    for (const s of ["VERIFIED ", "VERIFIED_PENDING", "APPROVED", "ACTIVE", "verify"]) {
      const m = mapCampaignStatus({ campaignSid: QE, status: s });
      expect(m.ok && m.status, s).not.toBe("verified");
    }
  });
});
describe("recording a check", () => {
  it("records the provider's status for the live active sender, with the expected sender, phone, service and context 'evidence'", async () => {
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "recorded", status: "verified" });
    expect(d.writes).toEqual([
      {
        p_studio_id: STUDIO,
        p_expected_sender_id: SENDER_ID,
        p_expected_phone: PHONE,
        p_messaging_service_sid: MG,
        p_campaign_sid: QE,
        p_campaign_status: "verified",
        p_context: "evidence",
        p_expected_checked_at: null,
      },
    ]);
  });
  it("passes the checked_at it read, so a stale check is refused (binding_changed) and nothing is overwritten", async () => {
    const existing: Binding = { sender_id: SENDER_ID, phone_number: PHONE, messaging_service_sid: MG, campaign_sid: QE, campaign_status: "suspended", checked_at: T1 };
    const d = db({ binding: existing });
    const original = d.admin.rpc.bind(d.admin);
    let raced = false;
    (d.admin as unknown as { rpc: typeof original }).rpc = ((fn: string, args?: Record<string, unknown>) => {
      if (fn === "record_studio_sms_campaign_binding" && !raced) {
        raced = true;
        existing.checked_at = "2026-12-05T00:00:00+00:00";
      }
      return original(fn, args);
    }) as typeof original;
    const out = await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO });
    expect(d.writes[0]!.p_expected_checked_at).toBe(T1);
    expect(out).toEqual({ result: "refused", reason: "binding_changed" });
    expect(d.binding()!.campaign_status).toBe("suspended");
  });
});
describe("telling the owner texting is ready", () => {
  beforeEach(() => {
    for (const [name, value] of Object.entries(HONE_OPEN_ENV)) vi.stubEnv(name, value);
  });
  afterEach(() => vi.unstubAllEnvs());
  const sync = (d: ReturnType<typeof db>) => syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO });
  it("writes one notice when the carrier's approval is first recorded, and none on later checks", async () => {
    const d = db();
    provider.script.campaigns = { [MG]: { campaignSid: QE, status: "PENDING" } };
    await sync(d);
    expect(notices).toEqual([]);
    provider.script.campaigns = { [MG]: { campaignSid: QE, status: "VERIFIED" } };
    await sync(d);
    await sync(d);
    expect(notices).toEqual([expect.objectContaining({ studioId: STUDIO, eventType: "texting_ready", dedupeKey: `texting_ready:${SENDER_ID}` })]);
  });
  it("a refused local number, which only Hone can correct, is told to the owner and to Hone once per refusal, and again only for the next one", async () => {
    const d = db();
    const answer = async (status: string) => {
      provider.script.campaigns = { [MG]: { campaignSid: QE, status } };
      await sync(d);
    };
    await answer("PENDING");
    await answer("FAILED");
    await answer("FAILED");
    expect(notices).toEqual([expect.objectContaining({ studioId: STUDIO, eventType: "texting_needs_changes", title: "Your texting number needs attention", href: "/settings/integrations/text-messaging" })]);
    await answer("PENDING");
    await answer("FAILED");
    expect(notices.map((n) => n.eventType)).toEqual(["texting_needs_changes", "texting_needs_changes"]);
    expect(new Set(notices.map((n) => n.dedupeKey)).size).toBe(2);
    expect(alerts.map((a) => a.event)).toEqual(["sms_number_needs_hone", "sms_number_needs_hone"]);
  });
  it("a working number the carrier suspends is told once, as stopped", async () => {
    const d = db();
    await sync(d);
    notices.length = 0;
    provider.script.campaigns = { [MG]: { campaignSid: QE, status: "SUSPENDED" } };
    await sync(d);
    await sync(d);
    expect(notices).toEqual([expect.objectContaining({ eventType: "texting_needs_changes", body: expect.stringMatching(/^Texts from your number have stopped\. Hone has been told/) })]);
    expect(alerts).toHaveLength(1);
  });
  it("a failed or refused record writes no notice", async () => {
    await sync(db({ writeFails: true }));
    provider.script.campaigns = { [MG]: { campaignSid: QE, status: "FAILED" } };
    await sync(db({ writeFails: true }));
    expect(notices).toEqual([]);
  });
});
describe("a read error writes nothing, so it can never write verified", () => {
  it("the provider read fails: no write, and an ops alert", async () => {
    provider = new FakeSmsProvisioningProvider({ campaigns: { [MG]: { campaignSid: QE, status: "VERIFIED" } }, campaignReadFails: "provider_unavailable" });
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "failed", reason: "provider_read_failed" });
    expect(d.writes).toEqual([]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ event: "sms_campaign_binding_check_failed", studioId: STUDIO });
    expect(JSON.stringify(alerts[0])).not.toContain(PHONE);
  });
  it("an answer 0229 would not accept: no write", async () => {
    provider = new FakeSmsProvisioningProvider({ campaigns: { [MG]: { campaignSid: "QE-not-a-sid", status: "VERIFIED" } } });
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "failed", reason: "provider_read_failed" });
    expect(d.writes).toEqual([]);
  });
  it("the state read fails: no provider call and no write", async () => {
    const d = db({ stateFails: true });
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "failed", reason: "state_read_failed" });
    expect(provider.calls.campaignRead).toBe(0);
    expect(d.writes).toEqual([]);
  });
  it("no live sender, or one that is not active: nothing to check", async () => {
    expect(await syncStudioCampaignBinding({ admin: db({ senders: [] }).admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "skipped", reason: "no_active_sender" });
    const notActive = db({ senders: [{ id: SENDER_ID, status: "provisioning", phone_number: PHONE, messaging_service_sid: MG }] });
    expect(await syncStudioCampaignBinding({ admin: notActive.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "skipped", reason: "no_active_sender" });
    expect(provider.calls.campaignRead).toBe(0);
    expect(notActive.writes).toEqual([]);
  });
  it("two live senders (a broken invariant): no guess, no write", async () => {
    const two = db({
      senders: [
        { id: SENDER_ID, status: "active", phone_number: PHONE, messaging_service_sid: MG },
        { id: "33333333-3333-4333-8333-333333333333", status: "active", phone_number: "+12125550456", messaging_service_sid: `MG${"c".repeat(32)}` },
      ],
    });
    expect(await syncStudioCampaignBinding({ admin: two.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "failed", reason: "state_read_failed" });
    expect(two.writes).toEqual([]);
  });
});
describe("a downgrade stops sends through 0423", () => {
  const ENV = ["VERCEL_ENV", "SMS_PHONE_HASH_KEYS", "SMS_PHONE_HASH_ACTIVE_KEY", "TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "TWILIO_HONE_ACCOUNT_SID", "TWILIO_HONE_AUTH_TOKEN", "TWILIO_HONE_REGISTRATION_ENABLED", "TWILIO_HONE_SENDING_ENABLED"] as const;
  const saved: Record<string, string | undefined> = {};
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    for (const k of ENV) saved[k] = process.env[k];
    Object.assign(process.env, HONE_OPEN_ENV);
    process.env.VERCEL_ENV = "production";
    process.env.SMS_PHONE_HASH_KEYS = JSON.stringify({ k1: Buffer.alloc(32, 0x5a).toString("base64") });
    process.env.SMS_PHONE_HASH_ACTIVE_KEY = "k1";
    process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
    process.env.TWILIO_AUTH_TOKEN = "token";
    process.env.TWILIO_FROM_NUMBER = "+15550001111";
    fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify({ sid: `SM${"0f".repeat(16)}` }), { status: 201 })));
    vi.stubGlobal("fetch", withNoProviderStop(fetchMock as never));
  });
  afterEach(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  const send = (admin: SupabaseClient) =>
    sendBookingConfirmationSmsToClient({
      admin,
      appointmentId: "a",
      startsAt: new Date("2026-12-09T15:00:00Z"),
      timezone: "America/New_York",
      studio: { id: STUDIO, name: "Maple", send_confirmation_sms: true, send_24h_sms_reminders: true, send_2h_sms_reminders: true },
      client: { phone: "+16475550123", sms_consent_at: "2026-12-01T00:00:00Z", sms_opted_out_at: null },
      intakeUrl: null,
      manageUrl: null,
    } as never);
  it("verified sends; the carrier suspends the campaign; once a STOP stands on the studio's own number, the next text is not sent", async () => {
    const d = db({ ownNumberKeyword: true });
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "recorded", status: "verified" });
    expect((await send(d.admin)).ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    provider.script.campaigns = { [MG]: { campaignSid: QE, status: "SUSPENDED" } };
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "recorded", status: "suspended" });
    expect(await send(d.admin)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });  it("verified sends; the carrier suspends the campaign; with no studio on the shared-number allowlist nothing more is sent, never from its suspended number", async () => {
    const d = db();
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "recorded", status: "verified" });
    expect((await send(d.admin)).ok).toBe(true);
    provider.script.campaigns = { [MG]: { campaignSid: QE, status: "SUSPENDED" } };
    expect(await syncStudioCampaignBinding({ admin: d.admin, provider, account: LEGACY, studioId: STUDIO })).toEqual({ result: "recorded", status: "suspended" });
    expect(await send(d.admin)).toEqual({ ok: false, skipped: true, reason: "no_approved_sender" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

});
describe("the sweep", () => {
  it("checks each studio with an active sender and counts outcomes", async () => {
    const d = db();
    expect(await syncCampaignBindings({ admin: d.admin, readerFor: () => provider })).toEqual({ checked: 1, recorded: 1, refused: 0, skipped: 0, failed: 0, read_failed: false, stopped_early: false, deferred: 0 });
  });
  it("lists studios through 0429's definer only (0191 revoked the senders table from service_role); a failed list is read_failed", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const admin = {
      rpc: (fn: string, a: Record<string, unknown> = {}) => {
        calls.push([fn, a]);
        return Promise.resolve({ data: null, error: { code: "42501" } });
      },
      from: (t: string) => {
        throw new Error(`no direct table read (${t})`);
      },
    } as unknown as SupabaseClient;
    expect(await syncCampaignBindings({ admin, readerFor: () => provider })).toEqual({ checked: 0, recorded: 0, refused: 0, skipped: 0, failed: 0, read_failed: true, stopped_early: false, deferred: 0 });
    expect(calls).toEqual([["studio_sms_campaign_sweep_batch", { p_limit: 1 }]]);
  });
  it("rotates by last ATTEMPT (never attempted first, ties by studio id): 250 permanently failing and 200 healthy senders are all attempted in three runs", async () => {
    const ids = Array.from({ length: 450 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const failing = new Set(ids.filter((_, i) => i % 9 < 5).slice(0, 250));
    expect(failing.size).toBe(250);
    const mg = (i: number) => `MG${i.toString(16).padStart(32, "0")}`;
    const attempted = new Map<string, number>();
    let clock = 0;
    const seen = new Set<string>();
    const recorded = new Set<string>();
    const admin = {
      rpc(fn: string, a: Record<string, unknown> = {}) {
        if (fn === "studio_sms_campaign_sweep_batch") {
          const order = [...ids].sort((x, y) => {
            const ax = attempted.get(x), ay = attempted.get(y);
            if (ax === undefined && ay !== undefined) return -1;
            if (ay === undefined && ax !== undefined) return 1;
            if (ax !== undefined && ay !== undefined && ax !== ay) return ax - ay;
            return x < y ? -1 : x > y ? 1 : 0;
          });
          const picked = order.slice(0, Number(a.p_limit));
          clock += 1;
          for (const id of picked) attempted.set(id, clock);
          return Promise.resolve({ data: picked.map((studio_id) => ({ studio_id })), error: null });
        }
        if (fn === "get_live_studio_sms_sender_registration_state") {
          const i = ids.indexOf(String(a.p_studio_id));
          seen.add(ids[i]);
          return Promise.resolve({
            data: {
              senders: [{ id: `s-${i}`, studio_id: ids[i], status: "active", phone_number: `+1212555${String(1000 + i).padStart(4, "0")}`, messaging_service_sid: mg(i) }],
              registrations: [],
              campaign_bindings: [],
            },
            error: null,
          });
        }
        if (fn === "record_studio_sms_campaign_binding") {
          recorded.add(String(a.p_studio_id));
          return Promise.resolve({ data: [{ result: "recorded", binding_id: "b" }], error: null });
        }
        return Promise.resolve({ data: null, error: { code: "XX000" } });
      },
      from: (t: string) => {
        throw new Error(`no direct table read (${t})`);
      },
    } as unknown as SupabaseClient;
    const many = new FakeSmsProvisioningProvider({
      campaigns: Object.fromEntries(
        ids.map((id, i) => [mg(i), failing.has(id) ? { campaignSid: "QE-unreadable", status: "VERIFIED" } : { campaignSid: QE, status: "VERIFIED" }]),
      ),
    });
    const runs = [];
    for (let r = 0; r < 3; r++) runs.push(await syncCampaignBindings({ admin, readerFor: () => many }));
    expect(runs.map((x) => x.checked)).toEqual([200, 200, 200]);
    expect(runs.reduce((n, x) => n + x.failed, 0)).toBeGreaterThanOrEqual(250);
    expect(seen.size).toBe(450);
    expect([...ids].filter((id) => !failing.has(id)).every((id) => recorded.has(id))).toBe(true);
    expect([...failing].some((id) => recorded.has(id))).toBe(false);
  });
});
describe("the sweep fits the cron's time budget (maxDuration)", () => {
  const ids = Array.from({ length: 12 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  const mg = (i: number) => `MG${i.toString(16).padStart(32, "0")}`;
  function rotation(stepMs: number) {
    const attempted = new Map<string, number>();
    const processed: string[] = [];
    let clock = 0;
    let now = 0;
    const admin = {
      rpc(fn: string, a: Record<string, unknown> = {}) {
        if (fn === "studio_sms_campaign_sweep_batch") {
          const order = [...ids].sort((x, y) => (attempted.get(x) ?? -1) - (attempted.get(y) ?? -1) || (x < y ? -1 : 1));
          const picked = order.slice(0, Number(a.p_limit));
          clock += 1;
          for (const id of picked) attempted.set(id, clock);
          return Promise.resolve({ data: picked.map((studio_id) => ({ studio_id })), error: null });
        }
        if (fn === "get_live_studio_sms_sender_registration_state") {
          const i = ids.indexOf(String(a.p_studio_id));
          processed.push(ids[i]!);
          now += stepMs;
          return Promise.resolve({
            data: {
              senders: [{ id: `s-${i}`, studio_id: ids[i], status: "active", phone_number: `+1212555${String(1000 + i)}`, messaging_service_sid: mg(i) }],
              registrations: [],
              campaign_bindings: [],
            },
            error: null,
          });
        }
        if (fn === "record_studio_sms_campaign_binding") return Promise.resolve({ data: [{ result: "recorded", binding_id: "b" }], error: null });
        return Promise.resolve({ data: null, error: { code: "XX000" } });
      },
      from: (t: string) => {
        throw new Error(`no direct table read (${t})`);
      },
    } as unknown as SupabaseClient;
    const many = new FakeSmsProvisioningProvider({ campaigns: Object.fromEntries(ids.map((_, i) => [mg(i), { campaignSid: QE, status: "VERIFIED" }])) });
    return { admin, many, attempted, processed, now: () => now };
  }
  it("a run that reaches its time budget stops, and the senders it did not reach are left unmarked", async () => {
    const r = rotation(10_000);
    const out = await syncCampaignBindings({ admin: r.admin, readerFor: () => r.many, now: r.now });
    expect(out.stopped_early).toBe(true);
    expect(out.checked).toBe(r.processed.length);
    expect(r.processed.length).toBeLessThan(ids.length);
    expect(r.now()).toBeLessThan(60_000);
    expect([...r.attempted.keys()].sort()).toEqual([...r.processed].sort());
  });
  it("the next run checks the senders the cut-off left, before any it already checked", async () => {
    const r = rotation(10_000);
    await syncCampaignBindings({ admin: r.admin, readerFor: () => r.many, now: r.now });
    const first = new Set(r.processed);
    r.processed.length = 0;
    const later = r.now();
    await syncCampaignBindings({ admin: r.admin, readerFor: () => r.many, now: () => r.now() - later });
    const left = ids.filter((id) => !first.has(id));
    expect(r.processed.slice(0, Math.min(left.length, r.processed.length))).toEqual(left.slice(0, r.processed.length));
  });
  it("with time to spare it checks every sender once and stops when the rotation comes back round", async () => {
    const r = rotation(1);
    const out = await syncCampaignBindings({ admin: r.admin, readerFor: () => r.many, now: r.now });
    expect(out).toMatchObject({ checked: ids.length, recorded: ids.length, stopped_early: false });
    expect(new Set(r.processed).size).toBe(ids.length);
  });
});
describe("right after the picker sets up a number", () => {
  it("checks that studio's campaign once, with the LIVE provider only, and never fails the owner's action on it", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("app/(app)/settings/integrations/text-messaging/actions.ts", "utf8");
    const hook = src.match(/async function checkCampaignAfterSetup[\s\S]*?\n}\n/)?.[0] ?? "";
    expect(src).toContain("const reader = await studioStatusReader(admin, studioId);");
    expect(readFileSync("lib/sms/studio-twilio.ts", "utf8")).toContain("const provider = account && campaignStatusReaderFor(account);");
    expect(hook).toContain("await (await answerCheck(createAdminClient(), studioId))?.();");
    expect(hook).toMatch(/catch/);
    expect(src.match(/if \(out\.ok\) await checkCampaignAfterSetup\(ctx\.actor\.studioId\);/g)).toHaveLength(2);
  });
});
