import { HONE_OPEN_ENV, LEGACY, US_STUDIO_ACCOUNT } from "../../fixtures/twilio-accounts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
vi.unmock("@/lib/sms/studio-allowlist");
vi.unmock("@/lib/sms/studio-country");
const alerts: Array<{ event: string }> = [];
vi.mock("@/lib/ops/alerts", () => ({
  recordOpsAlert: (a: { event: string }) => {
    alerts.push(a);
    return Promise.resolve();
  },
}));
import { SMS_STUDIO_ALLOWLIST_ENV } from "@/lib/sms/studio-allowlist";
import { SMS_SHARED_SENDER_COUNTRIES_ENV, parseSharedSenderCountries } from "@/lib/sms/shared-sender-countries";
import { resolveStudioSmsSender, smsDestinationScope } from "@/lib/sms/studio-sender";
import { isSmsDestinationInScope } from "@/lib/sms/phone";
import { sendSmsSafely } from "@/lib/sms/twilio";

const CA_STUDIO = "11111111-1111-4111-8111-111111111111";
const CA_STUDIO_2 = "33333333-3333-4333-8333-333333333333";
const US_STUDIO = "22222222-2222-4222-8222-222222222222";
const SHARED_FROM = "+16045550100";
const OWN = { messaging_service_sid: `MG${"7".repeat(32)}`, phone_number: "+16045550111" };
const OWN_US = { messaging_service_sid: OWN.messaging_service_sid, phone_number: "+18445550111" };
const CA_PHONE = "+16045550199";
const US_PHONE = "+12065550199";

type Jurisdiction = { data: unknown; error: unknown };
function admin(opts: { approved?: unknown[]; jurisdictions?: Record<string, Jurisdiction> } = {}) {
  const fromCalls: string[] = [];
  const client = {
    rpc: (fn: string) => {
      if (fn === "resolve_approved_studio_sms_sender") return Promise.resolve({ data: opts.approved ?? [], error: null });
      if (fn === "studio_sms_pause_state") return Promise.resolve({ data: { paused: false }, error: null });
      if (fn === "shared_texting_state") return Promise.resolve({ data: [{ state: "off", by_itself: true }], error: null });
      if (fn === "studio_sms_shared_fallback_refused") return Promise.resolve({ data: false, error: null });
      if (fn === "sms_legacy_stop_sender") return Promise.resolve({ data: { sender: null }, error: null });
      return Promise.resolve({ data: null, error: { message: `unexpected ${fn}` } });
    },
    from: (table: string) => {
      fromCalls.push(table);
      let studio = "";
      const b = {
        select: () => b,
        eq: (_c: string, v: string) => {
          studio = v;
          return b;
        },
        maybeSingle: () => Promise.resolve(opts.jurisdictions?.[studio] ?? { data: null, error: null }),
      };
      return b;
    },
  };
  return { client: client as unknown as SupabaseClient, fromCalls };
}
const CA = { data: { payment_country: "CA", payment_currency: "cad" }, error: null };
const US = { data: { payment_country: "US", payment_currency: "usd" }, error: null };
const BOTH = { [CA_STUDIO]: CA, [CA_STUDIO_2]: CA, [US_STUDIO]: US };
const env = (extra: Record<string, string> = {}) => ({ TWILIO_FROM_NUMBER: SHARED_FROM, ...extra });
const listed = (extra: Record<string, string> = {}) => env({ [SMS_STUDIO_ALLOWLIST_ENV]: `${CA_STUDIO},${CA_STUDIO_2}`, ...extra });
const SHARED = { ok: true, source: "shared", account: LEGACY, messagingServiceSid: null, senderE164: SHARED_FROM };

beforeEach(() => {
  alerts.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("the shared notification number serves only configured studios in its configured countries", () => {
  it("a listed Canadian studio texts from the shared number", async () => {
    const r = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, env({ [SMS_STUDIO_ALLOWLIST_ENV]: `${CA_STUDIO},${CA_STUDIO_2}` }));
    expect(r).toEqual(SHARED);
    const r2 = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO_2, env({ [SMS_STUDIO_ALLOWLIST_ENV]: `${CA_STUDIO},${CA_STUDIO_2}` }));
    expect(r2).toEqual(SHARED);
  });
  it("an unlisted studio gets no sender (no_active_sender, which callers record as no_approved_sender)", async () => {
    const a = admin({ jurisdictions: BOTH });
    const r = await resolveStudioSmsSender(a.client, CA_STUDIO_2, env({ [SMS_STUDIO_ALLOWLIST_ENV]: CA_STUDIO }));
    expect(r).toEqual({ ok: false, reason: "no_active_sender" });
    expect(a.fromCalls).toEqual([]);
  });
  it("a US studio is refused even when listed (the US is not in the default country list)", async () => {
    const r = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, US_STUDIO, env({ [SMS_STUDIO_ALLOWLIST_ENV]: `${CA_STUDIO},${US_STUDIO}` }));
    expect(r).toEqual({ ok: false, reason: "no_active_sender" });
  });
  it("an unset or empty allowlist admits no studio, and in production raises the alert", async () => {
    for (const raw of [undefined, "", "  "]) {
      const e = raw === undefined ? env() : env({ [SMS_STUDIO_ALLOWLIST_ENV]: raw });
      expect(await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, e), String(raw)).toEqual({ ok: false, reason: "no_active_sender" });
    }
    expect(alerts.map((a) => a.event)).not.toContain("sms_studio_allowlist_unset");
    await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, env({ VERCEL_ENV: "production" }));
    expect(alerts.map((a) => a.event)).toContain("sms_studio_allowlist_unset");
  });
  it("the documented production value (the two Canadian studios) keeps the texting studio and admits the second, and still refuses the US studio", async () => {
    const prod = env({ [SMS_STUDIO_ALLOWLIST_ENV]: `${CA_STUDIO},${CA_STUDIO_2}`, VERCEL_ENV: "production" });
    expect(await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, prod)).toEqual(SHARED);
    expect(await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO_2, prod)).toEqual(SHARED);
    expect(await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, US_STUDIO, prod)).toEqual({ ok: false, reason: "no_active_sender" });
    expect(alerts).toEqual([]);
  });
  it("a studio with no verified jurisdiction is refused; an unreadable one fails closed", async () => {
    expect(await resolveStudioSmsSender(admin({ jurisdictions: {} }).client, CA_STUDIO, listed())).toEqual({ ok: false, reason: "no_active_sender" });
    const broken = { [CA_STUDIO]: { data: null, error: { message: "boom" } } };
    expect(await resolveStudioSmsSender(admin({ jurisdictions: broken }).client, CA_STUDIO, listed())).toEqual({ ok: false, reason: "read_failed" });
    const odd = { [CA_STUDIO]: { data: { payment_country: "CA", payment_currency: "usd" }, error: null } };
    expect(await resolveStudioSmsSender(admin({ jurisdictions: odd }).client, CA_STUDIO, listed())).toEqual({ ok: false, reason: "read_failed" });
  });
  it("a studio's own approved sender wins over the shared number, for a US studio too, on that studio's own account", async () => {
    const a = admin({ approved: [OWN_US], jurisdictions: BOTH });
    const r = await resolveStudioSmsSender(a.client, US_STUDIO, env({ [SMS_STUDIO_ALLOWLIST_ENV]: CA_STUDIO, ...HONE_OPEN_ENV }));
    expect(r).toEqual({ ok: true, source: "studio", account: US_STUDIO_ACCOUNT, messagingServiceSid: OWN_US.messaging_service_sid, senderE164: OWN_US.phone_number });
    expect(a.fromCalls).toEqual([]);
    if (r.ok) expect([...smsDestinationScope(r)].sort()).toEqual(["CA", "US"]);
  });
  it("a malformed allowlist refuses every studio and raises the alert", async () => {
    const r = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, env({ [SMS_STUDIO_ALLOWLIST_ENV]: "not-a-uuid" }));
    expect(r).toEqual({ ok: false, reason: "no_active_sender" });
    expect(alerts.map((a) => a.event)).toContain("sms_studio_allowlist_malformed");
  });
});

describe("the shared number's countries are configuration, Canada by default", () => {
  it("parses: unset is Canada; CA and US are accepted; anything else is malformed", () => {
    for (const raw of [undefined, "", "  "]) {
      const p = parseSharedSenderCountries(raw);
      expect(p.ok && [...p.countries]).toEqual(["CA"]);
    }
    const both = parseSharedSenderCountries(" ca , US ");
    expect(both.ok && [...both.countries].sort()).toEqual(["CA", "US"]);
    for (const bad of ["*", "MX", "CA,", "CA;US", "CANADA", "CA US"]) expect(parseSharedSenderCountries(bad), bad).toEqual({ ok: false, reason: "malformed" });
  });
  it("by default the shared number texts Canadian phones only", async () => {
    const r = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, listed());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const scope = smsDestinationScope(r, listed());
    expect(isSmsDestinationInScope(CA_PHONE, scope)).toBe(true);
    expect(isSmsDestinationInScope(US_PHONE, scope)).toBe(false);
  });
  it("no setting widens the shared number past Canadian phones or admits a US studio", async () => {
    const on = env({ [SMS_SHARED_SENDER_COUNTRIES_ENV]: "CA,US", [SMS_STUDIO_ALLOWLIST_ENV]: `${CA_STUDIO},${US_STUDIO}` });
    expect(await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, US_STUDIO, on)).toEqual({ ok: false, reason: "no_active_sender" });
    const r = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, on);
    expect(r).toEqual(SHARED);
    if (!r.ok) return;
    const scope = smsDestinationScope(r, on);
    expect(isSmsDestinationInScope(CA_PHONE, scope)).toBe(true);
    expect(isSmsDestinationInScope(US_PHONE, scope)).toBe(false);
    expect([...smsDestinationScope(SHARED as never, env({ [SMS_SHARED_SENDER_COUNTRIES_ENV]: "US" }))]).toEqual([]);
  });
  it("US only by configuration closes the Canadian studios", async () => {
    const r = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, listed({ [SMS_SHARED_SENDER_COUNTRIES_ENV]: "US" }));
    expect(r).toEqual({ ok: false, reason: "no_active_sender" });
  });
  it("a malformed country list refuses the shared number for every studio, admits no phone, and raises the alert", async () => {
    const bad = listed({ [SMS_SHARED_SENDER_COUNTRIES_ENV]: "CA,MX" });
    const r = await resolveStudioSmsSender(admin({ jurisdictions: BOTH }).client, CA_STUDIO, bad);
    expect(r).toEqual({ ok: false, reason: "no_active_sender" });
    expect(alerts.map((a) => a.event)).toContain("sms_shared_sender_countries_malformed");
    expect([...smsDestinationScope(SHARED as never, bad)]).toEqual([]);
  });
  it("a malformed country list does not touch a studio's own approved sender", async () => {
    const r = await resolveStudioSmsSender(admin({ approved: [OWN_US], jurisdictions: BOTH }).client, US_STUDIO, env({ [SMS_SHARED_SENDER_COUNTRIES_ENV]: "nope", ...HONE_OPEN_ENV }));
    expect(r.ok && r.source).toBe("studio");
  });
});

describe("the shared Canadian number sends only for a Canadian studio, whatever the configuration says", () => {
  const FAILED = { data: null, error: { message: "read failed" } };
  const MISSING = { data: null, error: null };
  const UNKNOWN = { data: { payment_country: "MX", payment_currency: "mxn" }, error: null };
  const allListed = { [SMS_STUDIO_ALLOWLIST_ENV]: `${CA_STUDIO},${US_STUDIO}` };
  const configs: Array<[string, Record<string, string>]> = [
    ["default countries", env(allListed)],
    ["countries CA,US", env({ ...allListed, [SMS_SHARED_SENDER_COUNTRIES_ENV]: "CA,US" })],
    ["countries US", env({ ...allListed, [SMS_SHARED_SENDER_COUNTRIES_ENV]: "US" })],
  ];
  it("a Canadian studio is allowed", async () => {
    expect(await resolveStudioSmsSender(admin({ jurisdictions: { [CA_STUDIO]: CA } }).client, CA_STUDIO, env(allListed))).toEqual(SHARED);
  });
  it.each(configs)("a listed US studio is refused (%s)", async (_name, e) => {
    expect(await resolveStudioSmsSender(admin({ jurisdictions: { [US_STUDIO]: US } }).client, US_STUDIO, e)).toMatchObject({ ok: false });
  });
  it.each(configs)("a studio with no recorded jurisdiction is refused (%s)", async (_name, e) => {
    expect(await resolveStudioSmsSender(admin({ jurisdictions: { [US_STUDIO]: MISSING } }).client, US_STUDIO, e)).toMatchObject({ ok: false });
  });
  it.each(configs)("an unrecognised jurisdiction is refused (%s)", async (_name, e) => {
    expect(await resolveStudioSmsSender(admin({ jurisdictions: { [US_STUDIO]: UNKNOWN } }).client, US_STUDIO, e)).toMatchObject({ ok: false });
  });
  it.each(configs)("a failed jurisdiction read is refused (%s)", async (_name, e) => {
    expect(await resolveStudioSmsSender(admin({ jurisdictions: { [US_STUDIO]: FAILED } }).client, US_STUDIO, e)).toMatchObject({ ok: false });
  });
  it("an unset allowlist refuses a US studio, under every country setting", async () => {
    for (const countries of [undefined, "CA,US", "US"]) {
      const e = env(countries === undefined ? {} : { [SMS_SHARED_SENDER_COUNTRIES_ENV]: countries });
      expect(await resolveStudioSmsSender(admin({ jurisdictions: { [US_STUDIO]: US } }).client, US_STUDIO, e), String(countries)).toMatchObject({ ok: false });
    }
  });
  it("a studio's own approved number is not affected", async () => {
    const r = await resolveStudioSmsSender(admin({ approved: [OWN_US], jurisdictions: { [US_STUDIO]: US } }).client, US_STUDIO, env({ ...allListed, ...HONE_OPEN_ENV }));
    expect(r.ok && r.source).toBe("studio");
  });
});

describe("the provider call enforces the destination scope", () => {
  const prev = { ...process.env };
  beforeEach(() => {
    process.env.TWILIO_ACCOUNT_SID = `AC${"1".repeat(32)}`;
    process.env.TWILIO_AUTH_TOKEN = "test-token";
    delete process.env.VERCEL_ENV;
  });
  afterEach(() => {
    process.env = { ...prev };
  });
  it("refuses a US phone from the Canada-only shared number before any provider call", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const r = await sendSmsSafely({ account: LEGACY, to: US_PHONE, body: "x", messagingServiceSid: null, from: SHARED_FROM, destinations: new Set(["CA"] as const) });
    expect(r).toEqual({ ok: false, error: "sms_destination_outside_sender_scope", retryable: false, attempt: "refused" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("on a fenced (non-production) deployment the scope refusal still shows, and an in-scope send is fenced, with no provider call", async () => {
    process.env.VERCEL_ENV = "preview";
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const CA_ONLY = new Set(["CA"] as const);
    expect((await sendSmsSafely({ account: LEGACY, to: US_PHONE, body: "x", messagingServiceSid: null, from: SHARED_FROM, destinations: CA_ONLY })).ok === false).toBe(true);
    expect(await sendSmsSafely({ account: LEGACY, to: US_PHONE, body: "x", messagingServiceSid: null, from: SHARED_FROM, destinations: CA_ONLY })).toMatchObject({ error: "sms_destination_outside_sender_scope" });
    expect(await sendSmsSafely({ account: LEGACY, to: CA_PHONE, body: "x", messagingServiceSid: null, from: SHARED_FROM, destinations: CA_ONLY })).toMatchObject({ error: "sms_fenced_non_production", attempt: "none" });
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it("a call without a destination scope is refused", async () => {
    const r = await sendSmsSafely({ account: LEGACY, to: CA_PHONE, body: "x", messagingServiceSid: null, from: SHARED_FROM } as unknown as Parameters<typeof sendSmsSafely>[0]);
    expect(r).toMatchObject({ ok: false, error: "sms_destination_outside_sender_scope" });
  });
  it("sends a Canadian phone from the shared number, and a US phone from a studio's own number", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ sid: `SM${"ab".repeat(16)}` }), { status: 201 })),
    );
    expect((await sendSmsSafely({ account: LEGACY, to: CA_PHONE, body: "x", messagingServiceSid: null, from: SHARED_FROM, destinations: new Set(["CA"] as const) })).ok).toBe(true);
    expect((await sendSmsSafely({ account: LEGACY, to: US_PHONE, body: "x", messagingServiceSid: OWN.messaging_service_sid, from: OWN.phone_number, destinations: new Set(["CA", "US"] as const) })).ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});

describe("email is untouched by the shared number's rules", () => {
  it("no email sender reads the studio allowlist, the shared-number countries, the studio country or the SMS sender resolver", async () => {
    const { readdirSync, readFileSync, statSync } = await import("node:fs");
    const path = await import("node:path");
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) walk(p, out);
        else if (/\.(ts|tsx)$/.test(name)) out.push(p);
      }
      return out;
    };
    const files = walk(path.join(process.cwd(), "lib", "email"));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      for (const mod of ["sms/studio-allowlist", "sms/shared-sender-countries", "sms/studio-country", "sms/studio-sender"]) {
        expect(src, `${f} imports ${mod}`).not.toContain(mod);
      }
    }
  });
});
