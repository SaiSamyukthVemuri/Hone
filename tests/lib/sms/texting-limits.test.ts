import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { CA_STUDIO_ACCOUNT, CA_SUB_SID, HONE_OPEN_ENV, LEGACY, LEGACY_ENV, US_STUDIO_ACCOUNT, US_SUB_SID, US_SUB_TOKEN } from "../../fixtures/twilio-accounts";

type Alert = { event: string; severity: string; studioId: string | null; dedupeKey: string; safeDetails: Record<string, unknown> };
const S = vi.hoisted(() => ({ alerts: [] as Alert[], alertFails: false, calls: [] as Array<{ fn: string; args: Record<string, unknown> }>, answers: {} as Record<string, unknown>, sender: null as unknown }));
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: async (a: Alert) => {
    if (S.alertFails) throw new Error("down");
    S.alerts.push(a);
  },
}));
const admin = {
  rpc: async (fn: string, args: Record<string, unknown>) => {
    S.calls.push({ fn, args });
    const answer = S.answers[fn];
    return answer instanceof Error ? { data: null, error: { code: "57014", message: "slow" } } : { data: answer ?? null, error: null };
  },
} as unknown as SupabaseClient;
vi.mock("@/lib/supabase/admin-server", () => ({ createAdminClient: () => admin }));
vi.mock("@/lib/sms/studio-sender", async (load) => ({ ...(await load<object>()), resolveStudioSmsSender: async () => S.sender }));
vi.mock("@/lib/sms/subaccount-key", () => ({ forgetSubaccountKey: vi.fn(), subaccountKey: vi.fn(async (sid: string) => (sid === US_SUB_SID ? { ok: true, authToken: US_SUB_TOKEN } : { ok: false, reason: "unavailable" })) }));

vi.unmock("@/lib/sms/texting-limits");

const STUDIO = "22222222-2222-4222-8222-222222222222";
const row = (decision: string, reached: string[] = []) => [{ studio_id: STUDIO, decision, reached }];
let limits: typeof import("@/lib/sms/texting-limits");
let twilio: typeof import("@/lib/sms/twilio");
let costs: typeof import("@/lib/sms/texting-costs");
let ledger: typeof import("@/lib/sms/delivery-ledger");

beforeEach(async () => {
  vi.resetModules();
  Object.assign(S, { alerts: [], alertFails: false, calls: [], answers: {}, sender: { ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: "MG1", senderE164: "+18445550123" } });
  for (const [k, v] of Object.entries({ ...LEGACY_ENV, ...HONE_OPEN_ENV })) vi.stubEnv(k, v);
  vi.spyOn(console, "error").mockImplementation(() => {});
  limits = await import("@/lib/sms/texting-limits");
  twilio = await import("@/lib/sms/twilio");
  costs = await import("@/lib/sms/texting-costs");
  ledger = await import("@/lib/sms/delivery-ledger");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const text = (account: typeof LEGACY | typeof US_STUDIO_ACCOUNT, body = "Hi") =>
  twilio.sendSmsSafely({ account, to: "+16045550199", body, messagingServiceSid: `MG${"7".repeat(32)}`, from: null, destinations: new Set(["CA", "US"] as const) });

describe("one text against the limits", () => {
  const sent = vi.fn(async () => new Response(JSON.stringify({ sid: `SM${"ab".repeat(16)}` }), { status: 201 }));
  beforeEach(() => {
    sent.mockClear();
    vi.stubGlobal("fetch", sent);
  });
  it.each(["appointment_confirmation", "appointment_reminder_24h", "appointment_reminder_2h"] as const)(
    "reserves %s with the corresponding part count and stored account", async (appointmentPurpose) => {
      S.answers.reserve_scoped_studio_texts = row("open");
      S.answers.scoped_studio_text_still_permitted = true;
      const beforeDispatch = vi.fn(async () => {
        expect(S.calls.map((c) => c.fn)).toEqual(appointmentPurpose === "appointment_confirmation"
          ? ["reserve_scoped_studio_texts"]
          : ["reserve_scoped_studio_texts","scoped_studio_text_still_permitted"]);
        return true;
      });
      const out = await twilio.sendSmsSafely({
        account: US_STUDIO_ACCOUNT, appointmentPurpose, beforeDispatch, to: "+12125550123", body: "a".repeat(161),
        messagingServiceSid: "MG" + "7".repeat(32), from: null, destinations: new Set(["US"] as const),
      });
      expect(out).toMatchObject({ ok: true });
      expect(sent).toHaveBeenCalledOnce();
      expect(beforeDispatch).toHaveBeenCalledOnce();
      expect(S.calls).toEqual([{ fn: "reserve_scoped_studio_texts", args: {
        p_account_sid: US_SUB_SID, p_parts: 2, p_purpose: appointmentPurpose,
      } }, { fn: "scoped_studio_text_still_permitted", args: {
        p_account_sid: US_SUB_SID, p_purpose: appointmentPurpose,
      } }]);
    },
  );

  it.each([
    { title: "missing function", reply: new Error(), error: "texting_limit_not_read" },
    { title: "missing decision", reply: [], error: "texting_limit_not_read" },
    { title: "duplicate decisions", reply: [...row("open"), ...row("open")], error: "texting_limit_not_read" },
    { title: "missing studio", reply: [{ decision: "open", reached: [] }], error: "texting_limit_not_read" },
    { title: "invalid studio", reply: [{ studio_id: "bad", decision: "open", reached: [] }], error: "texting_limit_not_read" },
    { title: "zero studio", reply: [{ studio_id: "00000000-0000-0000-0000-000000000000", decision: "open", reached: [] }], error: "texting_limit_not_read" },
    { title: "missing limits", reply: [{ studio_id: STUDIO, decision: "open" }], error: "texting_limit_not_read" },
    { title: "invalid limits", reply: [{ studio_id: STUDIO, decision: "open", reached: [null] }], error: "texting_limit_not_read" },
    { title: "contradictory limit", reply: row("open", ["all_month_stop"]), error: "texting_limit_not_read" },
    { title: "unrecognized alert", reply: row("open", ["unknown"]), error: "texting_limit_not_read" },
    { title: "repeated warning", reply: row("open", ["studio_day_alert", "studio_day_alert"]), error: "texting_limit_not_read" },
    { title: "additional result field", reply: [{ ...row("open")[0], pending: true }], error: "texting_limit_not_read" },
    { title: "pilot or purpose revoked", reply: row("not_on"), error: "texting_not_on" },
  ])("holds the existing unscoped route closed on $title", async ({ reply, error }) => {
    S.answers.reserve_scoped_studio_texts = reply;
    S.answers.reserve_studio_texts = row("open");
    const result = await twilio.sendSmsSafely({
      account: US_STUDIO_ACCOUNT, appointmentPurpose: "appointment_confirmation", beforeDispatch: async () => true,
      to: "+12125550123", body: "Test",
      messagingServiceSid: "MG" + "7".repeat(32), from: null, destinations: new Set(["US"] as const),
    });
    expect(result).toMatchObject({ ok: false, error });
    expect(sent).not.toHaveBeenCalled();
    expect(S.calls.map((c) => c.fn)).toEqual(["reserve_scoped_studio_texts"]);
  });

  it.each([false, null, [], "true", 1, new Error("not available")].map((answer) => ({ answer })))(
    "rechecks the grant after a delayed confirmation consent read and refuses an uncertain or expired grant ($answer)", async ({ answer }) => {
      S.answers.reserve_scoped_studio_texts = row("open");
      S.answers.scoped_studio_text_still_permitted = true;
      const consent = vi.fn(async () => {
        await Promise.resolve();
        S.answers.scoped_studio_text_still_permitted = answer;
        return true;
      });
      expect(await twilio.sendSmsSafely({
        account: US_STUDIO_ACCOUNT, appointmentPurpose: "appointment_confirmation", beforeDispatch: consent,
        to: "+12125550123", body: "Test", messagingServiceSid: "MG" + "7".repeat(32), from: null, destinations: new Set(["US"] as const),
      })).toMatchObject({ ok: false, error: "sms_authorization_expired", attempt: "none", retryable: false });
      expect(consent).toHaveBeenCalledOnce();
      expect(S.calls.map((c) => c.fn)).toEqual(["reserve_scoped_studio_texts","scoped_studio_text_still_permitted"]);
      expect(sent).not.toHaveBeenCalled();
    },
  );

  it.each(["current", "withdrawn", "STOP", "consent removed", "missing"] as const)(
    "revalidates the actual dedicated confirmation at handoff with %s evidence", async (event) => {
      vi.spyOn(console, "log").mockImplementation(() => {});
      vi.stubEnv("SMS_PHONE_HASH_KEYS", JSON.stringify({ fixture: Buffer.alloc(32, 0x5a).toString("base64") }));
      vi.stubEnv("SMS_PHONE_HASH_ACTIVE_KEY", "fixture");
      const { sendBookingConfirmationSmsToClient } = await import("@/lib/sms/send-appointment");
      const phone = "+12125550123";
      Object.assign(S.answers, {
        texting_limit_state: row("open"),
        sms_send_permission_facts: { phone, purposes: ["appointment_confirmations"], unworded_consent: false, keywords: [] },
        sms_client_consent_version: "appointment_sms_consent_v2",
        sms_destination_blocked: false, claim_sms_send: true, studio_sms_pause_state: { paused: false },
        begin_appointment_sms_message: "11111111-1111-4111-8111-111111111111", note_sms_send_destination: true,
        reserve_scoped_studio_texts: row("open"), scoped_studio_text_still_permitted: true,
        record_sms_result: true, settle_sms_message: "settled",
      });
      const preceding: string[] = [];
      vi.stubGlobal("fetch", async () => {
        preceding.push(S.calls.at(-1)?.fn ?? "");
        return sent();
      });
      let reads = 0;
      const result = await sendBookingConfirmationSmsToClient({
        admin, appointmentId: "33333333-3333-4333-8333-333333333333", startsAt: new Date("2026-10-09T17:00:00Z"),
        timezone: "America/Toronto", studio: { id: STUDIO, name: "Synthetic", send_confirmation_sms: true,
          send_24h_sms_reminders: true, send_2h_sms_reminders: true },
        client: { phone, sms_consent_at: "2026-09-01T00:00:00Z", sms_opted_out_at: null, sms_opt_out_source: null },
        intakeUrl: null, manageUrl: null,
        phoneSuppression: async () => {
          if (++reads === 1) return { ok: true as const, suppressed: false };
          await Promise.resolve();
          if (event === "withdrawn") S.answers.scoped_studio_text_still_permitted = false;
          if (event === "missing") delete S.answers.scoped_studio_text_still_permitted;
          if (event === "consent removed") S.answers.sms_client_consent_version = "";
          return { ok: true as const, suppressed: event === "STOP" };
        },
      });
      expect(reads).toBe(2);
      const calls = S.calls.map((c) => c.fn);
      expect(calls.filter((fn) => fn === "reserve_scoped_studio_texts")).toHaveLength(1);
      expect(calls).not.toContain("reserve_studio_texts");
      expect(calls.filter((fn) => fn === "scoped_studio_text_still_permitted")).toHaveLength(
        event === "STOP" || event === "consent removed" ? 0 : 1);
      if (event !== "STOP") expect(calls.lastIndexOf("sms_client_consent_version")).toBeGreaterThan(calls.indexOf("reserve_scoped_studio_texts"));
      expect(result.ok).toBe(event === "current");
      expect(preceding).toEqual(event === "current" ? ["scoped_studio_text_still_permitted"] : []);
      expect(sent).toHaveBeenCalledTimes(event === "current" ? 1 : 0);
    },
  );

  it("does not consume a reminder claim if the scoped grant is already closed", async () => {
    S.answers.reserve_scoped_studio_texts = row("open");
    S.answers.scoped_studio_text_still_permitted = false;
    const handoff = vi.fn(async () => true);
    expect(await twilio.sendSmsSafely({
      account: US_STUDIO_ACCOUNT, appointmentPurpose: "appointment_reminder_2h", beforeDispatch: handoff,
      to: "+12125550123", body: "Test", messagingServiceSid: "MG" + "7".repeat(32), from: null, destinations: new Set(["US"] as const),
    })).toMatchObject({ ok: false, error: "sms_authorization_expired", attempt: "none" });
    expect(handoff).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });

  it("requires a fresh confirmation permission after reservation even if the scope is open", async () => {
    S.answers.reserve_scoped_studio_texts = row("open");
    S.answers.scoped_studio_text_still_permitted = true;
    const input = {
      account: US_STUDIO_ACCOUNT, appointmentPurpose: "appointment_confirmation", to: "+12125550123", body: "Test",
      messagingServiceSid: "MG" + "7".repeat(32), from: null, destinations: new Set(["US"] as const),
    } as const;
    expect(await twilio.sendSmsSafely(input)).toMatchObject({ ok: false, attempt: "none" });
    expect(S.calls).toEqual([]);
    expect(await twilio.sendSmsSafely({ ...input, beforeDispatch: async () => false })).toMatchObject({ ok: false, attempt: "none" });
    expect(S.calls.map((c) => c.fn)).toEqual(["reserve_scoped_studio_texts"]);
    expect(sent).not.toHaveBeenCalled();
  });

  it("keeps all three advisory thresholds compatible with a scoped appointment", async () => {
    S.answers.reserve_scoped_studio_texts = row("open", ["studio_day_alert", "studio_month_alert", "all_month_alert"]);
    expect(await limits.reserveText(US_STUDIO_ACCOUNT, "Test", "appointment_confirmation")).toEqual({ state: "open" });
    expect(S.calls.map((c) => c.fn)).toEqual(["reserve_scoped_studio_texts"]);
    expect(S.alerts.map((a) => a.safeDetails.limit)).toEqual(["studio_day_alert", "studio_month_alert", "all_month_alert"]);
  });

  it("refuses a change notice labelled as an appointment confirmation before spending", async () => {
    expect(await twilio.sendSmsSafely({
      account: US_STUDIO_ACCOUNT, purpose: "appointment_cancellation", appointmentPurpose: "appointment_confirmation",
      beforeDispatch: async () => true, to: "+12125550123", body: "Test", messagingServiceSid: "MG" + "7".repeat(32),
      from: null, destinations: new Set(["US"] as const),
    })).toMatchObject({ ok: false, error: "sms_authorization_expired", attempt: "none" });
    expect(S.calls).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    { from: "+18005550123", parts: 3 }, { from: "+18335550123", parts: 3 },
    { from: "+18445550123", parts: 3 }, { from: "+18555550123", parts: 3 },
    { from: "+18665550123", parts: 3 }, { from: "+18775550123", parts: 3 },
    { from: "+18885550123", parts: 3 }, { from: "+12125550123", parts: 2 },
    { from: null, parts: 3 },
  ])("counts a US confirmation with sender $from before any dispatch", async ({ from, parts }) => {
    S.answers.reserve_scoped_studio_texts = row("studio_month");
    const beforeDispatch = vi.fn(async () => true);
    const result = await twilio.sendSmsSafely({
      account: US_STUDIO_ACCOUNT, appointmentPurpose: "appointment_confirmation", beforeDispatch,
      to: "+12125550123", body: "A".repeat(305), from, messagingServiceSid: "MG" + "7".repeat(32),
      destinations: new Set(["US"] as const),
    });
    expect(result).toEqual({ ok: false, error: "texting_limit_reached", retryable: false, attempt: "none" });
    expect(S.calls).toEqual([{ fn: "reserve_scoped_studio_texts", args: {
      p_account_sid: US_SUB_SID, p_parts: parts, p_purpose: "appointment_confirmation",
    } }]);
    expect(beforeDispatch).not.toHaveBeenCalled();
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    { from: "+14165550123", parts: 2 }, { from: "+18445550123", parts: 3 }, { from: null, parts: 3 },
  ])("reserves Unicode parts on the counted Canadian route with sender $from", async ({ from, parts }) => {
    S.answers.reserve_shared_texts = row("open");
    const result = await twilio.sendSmsSafely({
      account: { owner: "legacy", countedStudio: STUDIO }, to: "+16045550199", body: "ç".repeat(133),
      messagingServiceSid: from ? null : "MG" + "7".repeat(32), from, destinations: new Set(["CA"] as const),
    });
    expect(result.ok).toBe(true);
    expect(S.calls).toEqual([{ fn: "reserve_shared_texts", args: { p_studio_id: STUDIO, p_parts: parts } }]);
    expect(sent).toHaveBeenCalledOnce();
  });

  it("uses the smaller segment when a service can choose the number after reservation", async () => {
    S.answers.reserve_studio_texts = row("open");
    expect(await text(US_STUDIO_ACCOUNT, "a".repeat(305))).toMatchObject({ ok: true });
    expect(S.calls).toEqual([{ fn: "reserve_studio_texts", args: { p_account_sid: US_SUB_SID, p_parts: 3 } }]);
    expect(sent).toHaveBeenCalledOnce();
  });

  it("its parts are counted before it leaves", async () => {
    S.answers.reserve_studio_texts = row("open");
    expect(await text(US_STUDIO_ACCOUNT, "a".repeat(161))).toMatchObject({ ok: true });
    expect(S.calls).toEqual([{ fn: "reserve_studio_texts", args: { p_account_sid: US_SUB_SID, p_parts: 2 } }]);
  });
  it.each(["studio_day", "studio_month", "all_month"])("at %s nothing is sent, nothing is tried again, and the record says there was no sender", async (decision) => {
    S.answers.reserve_studio_texts = row(decision);
    const result = await text(US_STUDIO_ACCOUNT);
    expect(result).toEqual({ ok: false, error: "texting_limit_reached", retryable: false, attempt: "none" });
    expect(ledger.settleOutcomeForSend(result)).toEqual({ outcome: "skipped", skipReason: "no_approved_sender" });
    expect(sent).not.toHaveBeenCalled();
  });
  it.each([["a failed read", new Error()], ["an unknown account", row("unknown_account")], ["an empty answer", []], ["a client's text that could not be checked yet", row("unchecked_texts")], ["a word nobody knows", row("toString")]])("%s sends nothing and may be tried again", async (_name, answer) => {
    S.answers.reserve_studio_texts = answer;
    expect(await text(US_STUDIO_ACCOUNT)).toEqual({ ok: false, error: "texting_limit_not_read", retryable: true, attempt: "refused" });
    expect(sent).not.toHaveBeenCalled();
  });
  it.each([["cannot be read", new Error()], ["are all reached", row("all_month", ["all_month_stop", "studio_month_stop", "studio_day_stop"])]])("the account in use before sends, is asked nothing and alerts nobody when the limits %s", async (_name, answer) => {
    S.answers.reserve_studio_texts = answer;
    expect(await text(LEGACY)).toMatchObject({ ok: true });
    expect(sent).toHaveBeenCalledTimes(1);
    expect([S.calls, S.alerts]).toEqual([[], []]);
  });
});

describe("whom an operator hears about", () => {
  it("texts held for an unchecked text: once a day for each account, with the job that ends it", async () => {
    S.answers.reserve_studio_texts = row("unchecked_texts");
    await text(US_STUDIO_ACCOUNT);
    await text(US_STUDIO_ACCOUNT);
    expect(S.alerts).toEqual([expect.objectContaining({ severity: "warning", event: "texts_held_unchecked", message: expect.stringContaining("/api/cron/sms-inbound-recovery") })]);
    expect(JSON.stringify(S.alerts.map((a) => ({ ...a, dedupeKey: null })))).not.toContain(US_SUB_SID);
  });
  it("each limit once for its day or month, with no account in the message", async () => {
    S.answers.reserve_studio_texts = row("open", ["studio_day_alert", "studio_month_alert", "all_month_alert"]);
    for (let i = 0; i < 3; i += 1) await limits.reserveText(US_STUDIO_ACCOUNT, "Hi");
    const day = new Date().toISOString().slice(0, 10);
    expect(S.alerts.map((a) => [a.severity, a.safeDetails.studio, a.dedupeKey])).toEqual([
      ["warning", STUDIO, `${US_SUB_SID}:${day}:studio_day_alert`],
      ["warning", STUDIO, `${US_SUB_SID}:${day.slice(0, 7)}:studio_month_alert`],
      ["warning", null, `all:${day.slice(0, 7)}:all_month_alert`],
    ]);
    expect(S.alerts.every((a) => a.studioId === null)).toBe(true);
    expect(JSON.stringify(S.alerts.map((alert) => ({ ...alert, dedupeKey: undefined })))).not.toContain(US_SUB_SID);
  });
  it("a stop is critical, and an alert that could not be saved is tried again with the next text", async () => {
    S.answers.texting_limit_state = row("studio_month", ["studio_month_stop"]);
    S.alertFails = true;
    await limits.resolveSenderWithinLimits(admin, STUDIO);
    S.alertFails = false;
    await limits.resolveSenderWithinLimits(admin, STUDIO);
    expect(S.alerts).toEqual([expect.objectContaining({ severity: "critical", event: "texting_limit_stopped" })]);
  });
});

describe("the sender for a text now", () => {
  it.each([["studio_day", "day"], ["studio_month", "month"], ["all_month", "month"]])("%s closes it quietly", async (decision, limit) => {
    S.answers.texting_limit_state = row(decision);
    expect(await limits.resolveSenderWithinLimits(admin, STUDIO)).toEqual({ ok: false, reason: "no_active_sender", sendingClosed: true, limit });
  });
  it("open gives the sender as it is; an unreadable answer is a failed read", async () => {
    S.answers.texting_limit_state = row("open");
    expect(await limits.resolveSenderWithinLimits(admin, STUDIO)).toBe(S.sender);
    for (const answer of [new Error(), row("unchecked_texts")]) {
      S.answers.texting_limit_state = answer;
      expect(await limits.resolveSenderWithinLimits(admin, STUDIO)).toEqual({ ok: false, reason: "read_failed" });
    }
  });
  it.each(["shared", "studio"] as const)("a %s number on the account in use before is never asked about, with every limit reached", async (source) => {
    S.sender = { ok: true, source, account: LEGACY, messagingServiceSid: null, senderE164: "+16045550100" };
    S.answers.texting_limit_state = row("all_month", ["all_month_stop"]);
    expect(await limits.resolveSenderWithinLimits(admin, STUDIO)).toBe(S.sender);
    expect(S.calls).toEqual([]);
  });
});

describe("reading what Twilio charged", () => {
  const PRICES: Record<string, string> = { sms: "3.10", "sms-messages-carrierfees": "1.20", phonenumbers: "2.15", totalprice: "6.45" };
  let asked: URL[];
  let change: (record: Record<string, unknown>) => Record<string, unknown> | null;
  beforeEach(() => {
    asked = [];
    change = (r) => r;
    S.answers = { texting_cost_reads_due: [{ account_sid: US_SUB_SID, month: "2026-03-01", through: "2026-03-10" }], save_studio_texting_costs: true };
    vi.stubGlobal("fetch", vi.fn(async (input: string, init: RequestInit) => {
      const url = new URL(input);
      asked.push(url);
      expect((init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from(`${US_SUB_SID}:${US_SUB_TOKEN}`).toString("base64")}`);
      const category = url.searchParams.get("Category")!;
      const record = change({ account_sid: US_SUB_SID, category, price: PRICES[category], price_unit: "usd" });
      return new Response(JSON.stringify({ usage_records: record ? [record] : [] }), { status: 200 });
    }));
  });
  const saved = () => S.calls.filter((c) => c.fn === "save_studio_texting_costs").map((c) => c.args);

  it("asks the studio's own account with its own key, and stores four figures for the days asked", async () => {
    expect(await costs.readTextingCosts(admin, 10_000)).toEqual({ ok: true, read: 1, failed: 0 });
    expect(asked.map((u) => [u.pathname, u.searchParams.get("StartDate"), u.searchParams.get("EndDate"), u.searchParams.get("IncludeSubaccounts")])).toEqual(
      Array(4).fill([`/2010-04-01/Accounts/${US_SUB_SID}/Usage/Records.json`, "2026-03-01", "2026-03-10", "false"]),
    );
    expect(saved()).toEqual([{ p_account_sid: US_SUB_SID, p_month: "2026-03-01", p_through: "2026-03-10", p_messages_usd: 3.1, p_carrier_fees_usd: 1.2, p_numbers_usd: 2.15, p_total_usd: 6.45 }]);
  });
  it("no use at all is a cost of zero", async () => {
    change = () => null;
    await costs.readTextingCosts(admin, 10_000);
    expect(saved()).toEqual([expect.objectContaining({ p_total_usd: 0 })]);
  });
  it.each([
    ["another account's record", (r: Record<string, unknown>) => ({ ...r, account_sid: CA_SUB_SID })],
    ["another currency", (r: Record<string, unknown>) => ({ ...r, price_unit: "cad" })],
    ["a price that is no number", (r: Record<string, unknown>) => ({ ...r, price: "n/a" })],
    ["an empty price", (r: Record<string, unknown>) => ({ ...r, price: "" })],
    ["a total that is not there yet", (r: Record<string, unknown>) => (r.category === "totalprice" ? null : r)],
  ])("%s is not stored as a cost, and an operator hears of it", async (_name, how) => {
    change = how;
    expect(await costs.readTextingCosts(admin, 10_000)).toEqual({ ok: true, read: 0, failed: 1 });
    expect(saved()).toEqual([]);
    expect(S.alerts.map((a) => a.event)).toEqual(["texting_cost_not_read"]);
  });
  it("one studio whose key cannot be read does not stop the next", async () => {
    S.answers.texting_cost_reads_due = [CA_STUDIO_ACCOUNT, US_STUDIO_ACCOUNT].map((a) => ({ account_sid: (a as { accountSid: string }).accountSid, month: "2026-03-01", through: "2026-03-10" }));
    expect(await costs.readTextingCosts(admin, 10_000)).toEqual({ ok: true, read: 1, failed: 1 });
  });
  it("prints no account, key or amount", async () => {
    change = (r) => ({ ...r, price_unit: "cad" });
    await costs.readTextingCosts(admin, 10_000);
    const shown = JSON.stringify([vi.mocked(console.error).mock.calls, S.alerts]);
    for (const secret of [US_SUB_SID, US_SUB_TOKEN, "3.10"]) expect(shown).not.toContain(secret);
  });
});
