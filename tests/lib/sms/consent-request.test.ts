import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { confirmSmsConsentRequest, issueSmsConsentRequest, loadSmsConsentRequest } from "@/lib/sms/consent-request";
import { generateSmsConsentRequestToken, verifySmsConsentRequestToken } from "@/lib/sms/consent-request-token";
import { APPOINTMENT_SMS_CONSENT_VERSION, appointmentSmsConsentWording } from "@/lib/sms/appointment-sms-copy";

// HON-93 (OPS decision, 6 Dec 2026): the practitioner REQUESTS; only the client's own submit records consent, with the current wording,
// its version, the time (the ledger's) and source practitioner_requested. Never marked on the client's behalf.

const STUDIO = { id: "22222222-2222-4222-8222-222222222222", name: "Glow Studio", timezone: "UTC" };
const CLIENT_ID = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-06T12:00:00Z");

type Row = Record<string, unknown> | null;
function fakeAdmin(rows: { client: Row; studio?: Row }) {
  const log: string[] = [];
  return {
    log,
    from(table: string) {
      log.push(`from:${table}`);
      const filters: Record<string, unknown> = {};
      const chain = {
        select: () => chain,
        eq: (c: string, v: unknown) => ((filters[c] = v), chain),
        is: () => chain,
        maybeSingle: async () => {
          if (table === "clients") {
            const c = rows.client;
            return { data: c && filters.id === c.id && filters.studio_id === c.studio_id ? c : null, error: null };
          }
          if (table === "studios") return { data: rows.studio ?? STUDIO, error: null };
          return { data: null, error: null };
        },
        insert: () => {
          log.push(`WRITE:${table}`);
          throw new Error("no direct writes");
        },
        update: () => {
          log.push(`WRITE:${table}`);
          throw new Error("no direct writes");
        },
      };
      return chain;
    },
    rpc: async (fn: string) => {
      log.push(`rpc:${fn}`);
      return { data: null, error: null };
    },
  };
}
const client = (over: Record<string, unknown> = {}) => ({
  sms_opted_out_at: null,
  sms_opt_out_source: null,
  id: CLIENT_ID,
  studio_id: STUDIO.id,
  email: "client@example.test",
  phone: "(604) 555-0123",
  archived_at: null,
  ...over,
});

beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
  process.env.NEXT_PUBLIC_APP_ORIGIN = "https://app.example.test";
});

const paused = async () => "needs_renewed_consent" as const;
const noGrace = async () => false;

describe("the practitioner's request", () => {
  it("is refused on the SERVER unless the client is in a paused state with no standing STOP (Privacy C.2 item 2)", async () => {
    const sent: unknown[] = [];
    const send = async (m: unknown) => (sent.push(m), { ok: true as const });
    const seen: unknown[] = [];
    for (const state of [null] as const) {
      const r = await issueSmsConsentRequest(fakeAdmin({ client: client() }), {
        studio: STUDIO,
        clientId: CLIENT_ID,
        now: NOW,
        send,
        state: async (c) => (seen.push(c), state),
      });
      expect(r).toEqual({ ok: false, error: "This client's texts are not waiting for a renewed agreement, so there is nothing to request." });
    }
    expect(sent).toEqual([]);
    // the check is given the client the server read (studio-scoped), including its STOP stamp
    expect(seen[0]).toMatchObject({ phone: "(604) 555-0123", sms_opted_out_at: null, sms_opt_out_source: null });
    for (const state of ["needs_renewed_consent", "needs_fresh_consent"] as const) {
      expect(await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, now: NOW, send, state: async () => state })).toEqual({ ok: true });
    }
  });
  it("records the requester: one log line per request sent, ids only (Sam, 6 Dec: record the requester)", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: unknown) => void lines.push(String(l)));
    try {
      const send = async () => ({ ok: true as const });
      const P = "44444444-4444-4444-8444-444444444444";
      expect(await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send, state: paused })).toEqual({ ok: true });
      const sent = lines.map((l) => JSON.parse(l)).filter((e) => e.event === "sms_consent_request_sent");
      expect(sent).toEqual([{ event: "sms_consent_request_sent", studioId: STUDIO.id, clientId: CLIENT_ID, requesterId: P, timestamp: NOW.toISOString() }]);
      expect(lines.join("\n")).not.toMatch(/client@example|6045550123|555-0123/);
      // A refused or failed request logs no "sent" line.
      lines.length = 0;
      await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send: async () => ({ ok: false }), state: paused });
      await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send, state: async () => null });
      expect(lines.filter((l) => l.includes("sms_consent_request_sent"))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
  it("logs each REFUSED request too: requester id and a closed reason code, ids only (Privacy P.4)", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: unknown) => void lines.push(String(l)));
    try {
      const P = "44444444-4444-4444-8444-444444444444";
      const send = async () => ({ ok: true as const });
      const base = { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send, state: paused };
      const cases: Array<[string, Parameters<typeof issueSmsConsentRequest>]> = [
        ["client_not_found", [fakeAdmin({ client: client({ studio_id: "other" }) }), base]],
        ["practitioner_withdrawn", [fakeAdmin({ client: client({ sms_opted_out_at: "2026-11-01T00:00:00Z", sms_opt_out_source: "practitioner" }) }), base]],
        ["not_waiting", [fakeAdmin({ client: client() }), { ...base, state: async () => null }]],
        ["no_email", [fakeAdmin({ client: client({ email: null }) }), base]],
        ["no_phone", [fakeAdmin({ client: client({ phone: "12" }) }), base]],
        ["send_failed", [fakeAdmin({ client: client() }), { ...base, send: async () => ({ ok: false }) }]],
      ];
      for (const [reason, args] of cases) {
        lines.length = 0;
        expect((await issueSmsConsentRequest(...args)).ok, reason).toBe(false);
        const refused = lines.map((l) => JSON.parse(l)).filter((e) => e.event === "sms_consent_request_refused");
        expect(refused, reason).toEqual([{ event: "sms_consent_request_refused", studioId: STUDIO.id, clientId: CLIENT_ID, requesterId: P, reason, timestamp: NOW.toISOString() }]);
        expect(lines.join("\n")).not.toMatch(/client@example|6045550123|555-0123|555-0999/);
      }
    } finally {
      spy.mockRestore();
    }
  });
  it("the action logs its own refusals (inactive, rate limited) through the same closed-reason logger", () => {
    const src = readFileSync("app/(app)/clients/[id]/sms-consent-request-actions.ts", "utf8");
    expect(src).toMatch(/logSmsConsentRequestRefused\(\{ studioId: studio\.id, clientId, requesterId: practitioner\.id, reason: "inactive", now \}\)/);
    expect(src).toMatch(/logSmsConsentRequestRefused\(\{ studioId: studio\.id, clientId, requesterId: practitioner\.id, reason: "rate_limited", now \}\)/);
  });
  it("the emailed link carries the requester, signed; a link without one still works", async () => {
    const P = "44444444-4444-4444-8444-444444444444";
    const sent: Array<{ text: string }> = [];
    await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send: async (m) => (sent.push(m), { ok: true }), state: paused });
    const tok = sent[0]!.text.match(/\/text-consent\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/)![1]!;
    expect(verifySmsConsentRequestToken(tok, NOW)).toMatchObject({ ok: true, requesterId: P });
    const old = generateSmsConsentRequestToken({ studioId: STUDIO.id, clientId: CLIENT_ID, phoneE164: "+16045550123", issuedAt: NOW });
    expect(verifySmsConsentRequestToken(old, NOW)).toMatchObject({ ok: true, requesterId: null });
    // Tampering with the requester breaks the signature.
    const [body, sig] = tok.split(".");
    const payload = JSON.parse(Buffer.from(body!.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    const forged = Buffer.from(JSON.stringify({ ...payload, r: "55555555-5555-4555-8555-555555555555" })).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
    expect(verifySmsConsentRequestToken(`${forged}.${sig}`, NOW)).toMatchObject({ ok: false, error: "bad_signature" });
  });
  it("the action: an ACTIVE practitioner of the server-resolved studio, rate limited per requester and client, and the requester passed on", () => {
    const src = readFileSync("app/(app)/clients/[id]/sms-consent-request-actions.ts", "utf8");
    const body = src.slice(src.indexOf("export async function requestSmsConsentFormAction"));
    const at = (s: string) => {
      const i = body.indexOf(s);
      expect(i, s).toBeGreaterThan(-1);
      return i;
    };
    // Order matters: the actor and studio come from the session, then the active check, then the limiter, then the studio-scoped read.
    const actor = at("await getCurrentPractitionerWithStudio()");
    const active = at("if (!practitioner.active) {");
    const limit = at('limitPractitionerClientEmail({ action: "sms_consent_request", practitionerId: practitioner.id, clientId })');
    const issue = at("issueSmsConsentRequest(createAdminClient(), {");
    expect(actor < active && active < limit && limit < issue).toBe(true);
    expect(body.slice(issue)).toMatch(/studio,\s*clientId,\s*requesterId: practitioner\.id,/);
    // The client is read only within the actor's own studio, never archived (the clients RLS rule is is_studio_member: 0087).
    const lib = readFileSync("lib/sms/consent-request.ts", "utf8");
    expect(lib).toMatch(/\.eq\("id", clientId\)\s*\.eq\("studio_id", studioId\)/);
    expect(lib).toContain("return c.archived_at ? null : c;");
  });
  it("by default the server uses the chart card's own check", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("lib/sms/consent-request.ts", "utf8")).toContain("args.state ?? ((c) => readClientTextConsentState(db as never, args.studio.id, c))");
  });
  it("refuses a practitioner-withdrawn client even if the state says paused (Codex P2 4818625810); a Twilio-STOP client is unchanged", async () => {
    const sent: unknown[] = [];
    const send = async (m: unknown) => (sent.push(m), { ok: true as const });
    for (const source of ["practitioner", "manual", null]) {
      const r = await issueSmsConsentRequest(fakeAdmin({ client: client({ sms_opted_out_at: "2026-11-01T00:00:00Z", sms_opt_out_source: source }) }), {
        studio: STUDIO, clientId: CLIENT_ID, now: NOW, send: send as never, state: paused,
      });
      expect(r.ok, String(source)).toBe(false);
    }
    expect(sent).toEqual([]);
    const twilio = await issueSmsConsentRequest(fakeAdmin({ client: client({ sms_opted_out_at: "2026-11-01T00:00:00Z", sms_opt_out_source: "twilio_stop" }) }), {
      studio: STUDIO, clientId: CLIENT_ID, now: NOW, send: send as never, state: paused,
    });
    expect(twilio).toEqual({ ok: true });
  });
  it("emails the client a link naming the studio, and writes nothing", async () => {
    const admin = fakeAdmin({ client: client() });
    const sent: Array<{ to: string; subject: string; text: string; html: string; studioIdentity?: unknown }> = [];
    const r = await issueSmsConsentRequest(admin, { studio: STUDIO, clientId: CLIENT_ID, now: NOW, send: async (m) => (sent.push(m), { ok: true }), state: paused, grace: noGrace });
    expect(r).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("client@example.test");
    expect(sent[0]!.subject).toBe("Glow Studio asks: may they text you about your appointments?");
    expect(sent[0]!.text).toMatch(/\/text-consent\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    expect(sent[0]!.text).toContain("Nothing changes unless you agree");
    expect(admin.log.filter((l) => l.startsWith("WRITE") || l.startsWith("rpc:"))).toEqual([]);
  });
  it("refuses a client in another studio, an archived client, or one without an email or a textable number", async () => {
    const send = async () => ({ ok: true as const });
    const other = await issueSmsConsentRequest(fakeAdmin({ client: client({ studio_id: "other" }) }), { studio: STUDIO, clientId: CLIENT_ID, now: NOW, send, state: paused });
    expect(other).toEqual({ ok: false, error: "Client not found in your studio." });
    expect(await issueSmsConsentRequest(fakeAdmin({ client: client({ archived_at: "2026-01-01" }) }), { studio: STUDIO, clientId: CLIENT_ID, now: NOW, send, state: paused })).toEqual({
      ok: false,
      error: "Client not found in your studio.",
    });
    expect((await issueSmsConsentRequest(fakeAdmin({ client: client({ email: null }) }), { studio: STUDIO, clientId: CLIENT_ID, now: NOW, send, state: paused })).ok).toBe(false);
    expect((await issueSmsConsentRequest(fakeAdmin({ client: client({ phone: "12" }) }), { studio: STUDIO, clientId: CLIENT_ID, now: NOW, send, state: paused })).ok).toBe(false);
  });
});

describe("the email's wording, chosen per client when it is sent (Sam, 6 Dec 2026)", () => {
  const RENEWAL_LINE_2 = "The wording of their texting agreement has changed, so they are asking you to agree again before any more texts are sent.";
  const FRESH_LINE_2 = "They need your agreement to text you under their current wording before any more texts are sent.";
  const GRACE_LINE_2 = "They need your agreement to text you under their current wording.";
  const PAUSED_LINE_4 = "Nothing changes unless you agree. Until then, appointment messages come by email. The link expires in 14 days.";
  const GRACE_LINE_4 = "Your appointment texts continue for a limited time. Nothing changes unless you agree. The link expires in 14 days.";
  const issue = async (state: () => Promise<"needs_renewed_consent" | "needs_fresh_consent">, grace: () => Promise<boolean>) => {
    const sent: Array<{ text: string; html: string }> = [];
    const r = await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, now: NOW, send: async (m) => (sent.push(m), { ok: true }), state, grace });
    expect(r).toEqual({ ok: true });
    return sent[0]!;
  };
  const lines = (m: { text: string }) => m.text.split("\n\n");

  it("on the renewal list (an earlier recorded wording), not on the grace: the shipped wording", async () => {
    const m = await issue(paused, noGrace);
    expect(lines(m)[1]).toBe(RENEWAL_LINE_2);
    expect(lines(m)[3]).toBe(PAUSED_LINE_4);
    expect(m.text).not.toMatch(/continue/i);
  });
  it("no recorded wording, not on the grace: never says the wording 'has changed' (it was never recorded), and promises no texts", async () => {
    const m = await issue(async () => "needs_fresh_consent", noGrace);
    expect(lines(m)[1]).toBe(FRESH_LINE_2);
    expect(lines(m)[3]).toBe(PAUSED_LINE_4);
    expect(m.text).not.toMatch(/has changed|continue/i);
    expect(m.html).not.toMatch(/has changed|continue/i);
  });
  it("on the grace (the shared whole gate sends one of its appointment texts as a grace send): Privacy's lines 2 and 4, and no date", async () => {
    for (const state of [paused, async () => "needs_fresh_consent" as const]) {
      const m = await issue(state, async () => true);
      expect(lines(m)[1]).toBe(GRACE_LINE_2);
      expect(lines(m)[3]).toBe(GRACE_LINE_4);
      expect(m.html).toContain("Your appointment texts continue for a limited time.");
      expect(m.text).not.toMatch(/has changed|through|\b20\d\d\b/);
    }
  });
  it("a failed grace read promises nothing", async () => {
    const m = await issue(paused, async () => {
      throw new Error("read failed");
    });
    expect(m.text).not.toMatch(/continue/i);
  });
  it("the grace is read through the chart's whole-gate check with the studio's own switches, for the client being emailed", () => {
    const src = readFileSync("lib/sms/consent-request.ts", "utf8");
    const body = src.slice(src.indexOf("export async function issueSmsConsentRequest"));
    expect(body).toMatch(/readClientTextConsent\(db as never, gateStudio\(args\.studio\), c\)\)\.graceUntil !== null/);
    expect(body.indexOf("args.grace ??")).toBeLessThan(body.indexOf("smsConsentRequestEmail("));
  });
});

describe("the client's own confirmation", () => {
  const token = () => generateSmsConsentRequestToken({ studioId: STUDIO.id, clientId: CLIENT_ID, phoneE164: "+16045550123", issuedAt: NOW });

  it("loads the studio's display name and a masked number, never the full number", async () => {
    const r = await loadSmsConsentRequest(fakeAdmin({ client: client() }), token(), NOW);
    expect(r).toMatchObject({ ok: true, studioDisplayName: "Glow Studio" });
    expect(JSON.stringify(r)).not.toContain("6045550123");
  });
  it("on grace when the page is opened, it carries the grace's last day in the studio's time zone; otherwise none (Sam, 6 Dec)", async () => {
    const until = new Date("2027-02-08T05:00:00Z");
    const seen: unknown[] = [];
    const onGrace = async (s: unknown, c: unknown) => (seen.push([s, c]), until);
    const r = await loadSmsConsentRequest(fakeAdmin({ client: client(), studio: { ...STUDIO, timezone: "America/Toronto" } }), token(), NOW, onGrace);
    expect(r).toMatchObject({ ok: true, graceLastDay: "February 7, 2027" });
    // The check is given the studio row (its switches) and the client the server read.
    expect(seen[0]).toMatchObject([{ id: STUDIO.id }, { id: CLIENT_ID, phone: "(604) 555-0123" }]);
    expect(await loadSmsConsentRequest(fakeAdmin({ client: client() }), token(), NOW, async () => null)).toMatchObject({ ok: true, graceLastDay: null });
  });
  it("by default the page reads the grace through the chart's whole-gate check, at the moment it is opened", () => {
    const lib = readFileSync("lib/sms/consent-request.ts", "utf8");
    expect(lib).toContain("grace: GraceReader = async (studio, c) => (await readClientTextConsent(db as never, gateStudio(studio), c)).graceUntil");
    expect(readFileSync("app/text-consent/[token]/page.tsx", "utf8")).toContain("loadSmsConsentRequest(createAdminClient(), token, new Date())");
  });
  it("the page shows the grace's last day only while on grace; otherwise the shipped intro is unchanged", () => {
    const page = readFileSync("app/text-consent/[token]/page.tsx", "utf8");
    expect(page).toContain("Your appointment texts continue through {loaded.graceLastDay}. After that they stop, and appointment messages come by email, until you tick the box and save.");
    expect(page).toContain("{loaded.graceLastDay ? (");
    expect(page).toMatch(/has changed, so they are asking you to agree again\. Nothing changes unless you tick the box and save; until then, appointment\s+messages come by email\./);
  });
  it("a link whose number no longer matches the file, an expired or a forged link loads nothing and names no studio", async () => {
    expect(await loadSmsConsentRequest(fakeAdmin({ client: client({ phone: "(604) 555-0999" }) }), token(), NOW)).toEqual({ ok: false });
    expect(await loadSmsConsentRequest(fakeAdmin({ client: client() }), token(), new Date(NOW.getTime() + 15 * 86_400_000))).toEqual({ ok: false });
    expect(await loadSmsConsentRequest(fakeAdmin({ client: client() }), "forged.token", NOW)).toEqual({ ok: false });
  });
  it("records only on the client's own ticked box, with the current wording and version, source practitioner_requested", async () => {
    const recorded: unknown[] = [];
    const record = async (_a: unknown, input: unknown) => (recorded.push(input), { ok: true as const, rows: 2 });
    const admin = fakeAdmin({ client: client() });
    expect(await confirmSmsConsentRequest(admin, token(), { ticked: false, renderedVersion: APPOINTMENT_SMS_CONSENT_VERSION }, NOW, record)).toEqual({
      ok: false,
      error: "Tick the box to agree, or close this page to leave things as they are.",
    });
    expect(recorded).toEqual([]);
    expect((await confirmSmsConsentRequest(admin, token(), { ticked: true, renderedVersion: "appointment_sms_consent_v2" }, NOW, record)).ok).toBe(false);
    expect(recorded).toEqual([]);
    expect(await confirmSmsConsentRequest(admin, token(), { ticked: true, renderedVersion: APPOINTMENT_SMS_CONSENT_VERSION }, NOW, record)).toEqual({ ok: true });
    expect(recorded).toEqual([
      {
        studioId: STUDIO.id,
        clientId: CLIENT_ID,
        agreedPhone: "+16045550123",
        purposes: ["appointment_confirmations", "appointment_reminders"],
        wordingText: appointmentSmsConsentWording("Glow Studio"),
        wordingVersion: APPOINTMENT_SMS_CONSENT_VERSION,
        source: "practitioner_requested",
      },
    ]);
  });
  it("on the client's own confirmation, logs the requester from the signed link again, ids only (Privacy P.4)", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: unknown) => void lines.push(String(l)));
    try {
      const P = "44444444-4444-4444-8444-444444444444";
      const tok = generateSmsConsentRequestToken({ studioId: STUDIO.id, clientId: CLIENT_ID, phoneE164: "+16045550123", issuedAt: NOW, requesterId: P });
      const record = async () => ({ ok: true as const, rows: 2 });
      expect(await confirmSmsConsentRequest(fakeAdmin({ client: client() }), tok, { ticked: true, renderedVersion: APPOINTMENT_SMS_CONSENT_VERSION }, NOW, record)).toEqual({ ok: true });
      const confirmed = lines.map((l) => JSON.parse(l)).filter((e) => e.event === "sms_consent_request_confirmed");
      expect(confirmed).toEqual([{ event: "sms_consent_request_confirmed", studioId: STUDIO.id, clientId: CLIENT_ID, requesterId: P, timestamp: NOW.toISOString() }]);
      expect(lines.join("\n")).not.toMatch(/client@example|6045550123|555-0123/);
      // Nothing recorded (unticked, or the write failed): no "confirmed" line.
      lines.length = 0;
      await confirmSmsConsentRequest(fakeAdmin({ client: client() }), tok, { ticked: false, renderedVersion: APPOINTMENT_SMS_CONSENT_VERSION }, NOW, record);
      await confirmSmsConsentRequest(fakeAdmin({ client: client() }), tok, { ticked: true, renderedVersion: APPOINTMENT_SMS_CONSENT_VERSION }, NOW, async () => ({ ok: true as const, rows: 0 }));
      expect(lines.filter((l) => l.includes("sms_consent_request_confirmed"))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
  it("a number changed since the link was sent records nothing", async () => {
    const recorded: unknown[] = [];
    const record = async (_a: unknown, input: unknown) => (recorded.push(input), { ok: true as const, rows: 2 });
    const r = await confirmSmsConsentRequest(fakeAdmin({ client: client({ phone: "(604) 555-0999" }) }), token(), { ticked: true, renderedVersion: APPOINTMENT_SMS_CONSENT_VERSION }, NOW, record);
    expect(r.ok).toBe(false);
    expect(recorded).toEqual([]);
  });
});

describe("the client's page copy (Privacy C.2)", () => {
  const read = (f: string) => readFileSync(f, "utf8");
  it("the done message never promises texts while a STOP may stand", () => {
    const form = read("app/text-consent/[token]/TextConsentForm.tsx");
    expect(form).toContain(
      "Thank you. {studioName} has your agreement. Texts start unless you have replied STOP to one of its texts; if you have, reply START to that studio&rsquo;s number. Reply STOP to any text to stop.",
    );
    expect(form).not.toContain("can now text you");
    // START goes to the studio's own number (STOP and START are keyed by sender), never to "that number" read as the client's own.
    expect(form).not.toContain("reply START to that number.");
  });
  it("a dead link does not claim it was replaced (older links stay valid for their 14 days)", () => {
    const page = read("app/text-consent/[token]/page.tsx");
    expect(page).not.toMatch(/replaced/);
    expect(page).toContain("It may have expired, or the mobile number on your file may have changed. Ask your studio to send a new one.");
  });
  it("the page links the SMS terms next to the box", () => {
    expect(read("app/text-consent/[token]/TextConsentForm.tsx")).toMatch(/href="\/sms-terms"/);
  });
});
