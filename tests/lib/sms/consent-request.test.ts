import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextConsentDone } from "@/app/text-consent/[token]/TextConsentForm";
import { confirmSmsConsentRequest, issueSmsConsentRequest, loadSmsConsentRequest, smsConsentRequestEmail } from "@/lib/sms/consent-request";
import { verifySmsConsentRequestToken } from "@/lib/sms/consent-request-token";
import { client, CLIENT_ID, emailedLink, fakeAdmin, NOW, PHONE, REQUESTER, requestArgs, requestEnvironment, REVISION, SENDER, STUDIO, type RequestRows } from "./consent-request-fixture";
import { readClientTextConsentState } from "@/lib/sms/client-consent-state";
import { heldConsentText } from "@/lib/sms/shared-number-hold";
import { appointmentSmsConsentText, smsConsentWording, smsConsentShown } from "@/lib/sms/appointment-sms-copy";

// Exercise the stored owner on both routes, including lookups by studio alone.
vi.unmock("@/lib/sms/sender-account-read");
vi.mock("@/app/text-consent/[token]/actions", () => ({ confirmTextConsentFormAction: vi.fn() }));

const SHOWN = smsConsentShown(appointmentSmsConsentText("Glow Studio"));
const ACCEPT = { ticked: true, shown: SHOWN };
const STOP = { sender: SENDER, last_stop_at: "2026-11-01T00:00:00Z", last_start_at: null };
beforeEach(requestEnvironment);
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the practitioner's request", () => {
  it("binds the offered text types to the email, page and exact approval receipt", async () => {
    const scope = { confirmations: false, reminder_24h: false, reminder_2h: true };
    const db = fakeAdmin({ client: client(), scope, written: 1, identityName: STUDIO.name });
    const { token, emails } = await emailedLink(db);
    const page = await loadSmsConsentRequest(db, token, NOW);
    if (!page.ok) throw new Error("Expected an available renewal");
    const note = "This studio currently offers only 2-hour reminders by text.";
    expect(page.text.availability).toContain(note);
    expect(page.text.label).toBe("I agree to receive only 2-hour reminders by text from Glow Studio through Hone.");
    expect(page.text.version).toBe("appointment_sms_pilot_v1_4");
    for (const body of [emails[0]!.text, emails[0]!.html]) {
      expect(body).toContain(note);
      expect(body).not.toContain("appointment confirmations and reminders by text message");
    }
    const input = { ticked: true, shown: smsConsentShown(page.text) };
    expect((await confirmSmsConsentRequest(db, token, ACCEPT, NOW)).ok).toBe(false);
    for (const changed of ["ordinary", "closed", { ...scope, confirmations: true }]) {
      db.rows.scope = changed;
      expect(await loadSmsConsentRequest(db, token, NOW)).toEqual({ ok: false });
      expect((await confirmSmsConsentRequest(db, token, input, NOW)).ok).toBe(false);
    }
    expect(db.writes).toEqual([]);
    db.rows.scope = scope;
    for (const changed of [null, "Another studio", "Glow\nStudio"]) {
      db.rows.identityName = changed;
      expect(await loadSmsConsentRequest(db, token, NOW)).toEqual({ ok: false });
      expect((await confirmSmsConsentRequest(db, token, input, NOW)).ok).toBe(false);
    }
    expect(db.writes).toEqual([]);
    db.rows.identityName = STUDIO.name;
    expect(await confirmSmsConsentRequest(db, token, input, NOW)).toEqual({ ok: true });
    expect(db.writes).toHaveLength(1);
    expect(db.writes[0]).toMatchObject({
      p_wording_version: page.text.version, p_wording_text: smsConsentWording(page.text),
    });
    expect((await confirmSmsConsentRequest(db, token, input, NOW)).ok).toBe(false);
    expect(db.writes).toHaveLength(1);
  });

  it.each([null, "Glow\nStudio", "Glow\tStudio", "x".repeat(31)])("requires a confirmed pilot identity before sending an email %j", async identityName => {
    const db = fakeAdmin({ client: client(), identityName, scope: { confirmations: true, reminder_24h: false, reminder_2h: false } });
    const send = vi.fn(async () => ({ ok: true }));
    expect((await issueSmsConsentRequest(db, { ...requestArgs, send })).ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(db.writes).toEqual([]);
  });

  it("does not offer or send a renewal for missing scope, no eligible purpose or incompatible sender", async () => {
    const send = vi.fn(async () => ({ ok: true }));
    for (const rows of [
      { scope: "closed" }, { scope: null }, { scope: { confirmations: true } }, { unavailable: "client_sms_scope" },
      { scope: { confirmations: false, reminder_24h: false, reminder_2h: false } },
      { legacy: true, scope: { confirmations: true, reminder_24h: false, reminder_2h: false } },
    ]) {
      const db = fakeAdmin({ client: client(), ...rows });
      expect(await readClientTextConsentState(db, STUDIO.id, client())).toBeNull();
      expect((await issueSmsConsentRequest(db, { ...requestArgs, send })).ok).toBe(false);
      expect(db.writes).toEqual([]);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("does not ask a client without their own stamp even if another client agreed on that phone", async () => {
    const sent: unknown[] = [];
    const result = await issueSmsConsentRequest(fakeAdmin({ client: client({ sms_consent_at: null }) }), {
      ...requestArgs,
      send: async (message) => (sent.push(message), { ok: true as const }),
    });
    expect(result.ok).toBe(false);
    expect(sent).toEqual([]);
  });
  it("refuses a current client, unavailable evidence, an unresolved STOP or an unavailable sender on the server", async () => {
    const send = vi.fn(async () => ({ ok: true }));
    const denied: Partial<RequestRows>[] = [
      { context: null }, { context: {} }, { unavailable: "sms_renewal_context" },
      { unavailable: "sms_send_permission_facts" }, { unavailable: "resolve_approved_studio_sms_sender" },
      { facts: { keywords: [STOP] } }, { facts: { keywords: [{ ...STOP, sender: "+16045550199" }] } },
      { facts: { keywords: [{ ...STOP, sender: null }] } }, { facts: { keyring_gap: true } }, { facts: { withdrawn: true } },
    ];
    for (const change of denied) {
      const db = fakeAdmin({ client: client(), ...change });
      expect(await issueSmsConsentRequest(db, { ...requestArgs, send })).toEqual({
        ok: false, error: "This client's texts are not waiting for a renewed agreement, so there is nothing to request.",
      });
      expect(db.writes).toEqual([]);
    }
    vi.stubEnv("TWILIO_HONE_SENDING_ENABLED", "false");
    expect((await issueSmsConsentRequest(fakeAdmin(), { ...requestArgs, send })).ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });
  it("does not issue or reveal a link when the email service throws", async () => {
    const audit = vi.spyOn(console, "log").mockImplementation(() => {});
    const db = fakeAdmin();
    const result = await issueSmsConsentRequest(db, { ...requestArgs, send: async (message) => { throw new Error(message.to + message.text); } });
    expect(result).toEqual({ ok: false, error: "The request email could not be sent. Please try again." });
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/client@example|text-consent|6045550123|555-0123/);
    expect(db.writes).toEqual([]);
  });
  it("records the requester: one log line per request sent, ids only (owner decision, 6 Dec: record the requester)", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: unknown) => void lines.push(String(l)));
    try {
      const send = async () => ({ ok: true as const });
      const P = REQUESTER;
      expect(await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send })).toEqual({ ok: true });
      const sent = lines.map((l) => JSON.parse(l)).filter((e) => e.event === "sms_consent_request_sent");
      expect(sent).toEqual([{ event: "sms_consent_request_sent", studioId: STUDIO.id, clientId: CLIENT_ID, requesterId: P, timestamp: NOW.toISOString() }]);
      expect(lines.join("\n")).not.toMatch(/client@example|6045550123|555-0123/);
      lines.length = 0;
      await issueSmsConsentRequest(fakeAdmin({ client: client() }), { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send: async () => ({ ok: false }) });
      await issueSmsConsentRequest(fakeAdmin({ client: client(), context: null }), { ...requestArgs, send });
      expect(lines.filter((l) => l.includes("sms_consent_request_sent"))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });
  it("logs each REFUSED request too: requester id and a closed reason code, ids only (Privacy P.4)", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((l: unknown) => void lines.push(String(l)));
    try {
      const P = REQUESTER;
      const send = async () => ({ ok: true as const });
      const base = { studio: STUDIO, clientId: CLIENT_ID, requesterId: P, now: NOW, send };
      const cases: Array<[string, Parameters<typeof issueSmsConsentRequest>]> = [
        ["client_not_found", [fakeAdmin({ client: client({ studio_id: "other" }) }), base]],
        ["practitioner_withdrawn", [fakeAdmin({ client: client({ sms_opted_out_at: "2026-11-01T00:00:00Z", sms_opt_out_source: "practitioner" }) }), base]],
        ["not_waiting", [fakeAdmin({ client: client(), context: null }), base]],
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
  it("requires a signed practitioner identity on every new request", async () => {
    const { token: tok } = await emailedLink(fakeAdmin());
    expect(verifySmsConsentRequestToken(tok, NOW)).toMatchObject({ ok: true, requesterId: REQUESTER });
    const send = vi.fn(async () => ({ ok: true }));
    expect((await issueSmsConsentRequest(fakeAdmin(), { ...requestArgs, send, requesterId: "" })).ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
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
    const actor = at("await getCurrentPractitionerWithStudio()");
    const active = at("if (!practitioner.active) {");
    const limit = at('limitPractitionerClientEmail({ action: "sms_consent_request", practitionerId: practitioner.id, clientId })');
    const issue = at("issueSmsConsentRequest(createAdminClient(), {");
    expect(actor < active && active < limit && limit < issue).toBe(true);
    expect(body.slice(issue)).toMatch(/studio,\s*clientId,\s*requesterId: practitioner\.id,/);
    const lib = readFileSync("lib/sms/consent-request.ts", "utf8");
    expect(lib).toMatch(/\.eq\("id", clientId\)\s*\.eq\("studio_id", studioId\)/);
    expect(lib).toContain("data.archived_at !== null) return null;");
  });
  it("the chart and request both use the same studio-scoped eligibility decision", async () => {
    for (const context of [null, { revision: REVISION }]) {
      const db = fakeAdmin({ client: client(), context });
      const state = await readClientTextConsentState(db, STUDIO.id, client());
      expect(state).toBe(context ? "needs_fresh_consent" : null);
      const send = vi.fn(async () => ({ ok: true }));
      expect((await issueSmsConsentRequest(db, { ...requestArgs, send })).ok).toBe(Boolean(state));
      expect(send).toHaveBeenCalledTimes(state ? 1 : 0);
      expect(db.calls.filter((fn) => fn === "sms_renewal_context")).toHaveLength(2);
    }
  });
  it("blocks practitioner withdrawals and unresolved Twilio stamps until an explained START", async () => {
    const send = vi.fn(async () => ({ ok: true }));
    for (const source of ["practitioner", "manual", null, "twilio_stop"]) {
      const db = fakeAdmin({ client: client({ sms_opted_out_at: STOP.last_stop_at, sms_opt_out_source: source }) });
      expect((await issueSmsConsentRequest(db, { ...requestArgs, send })).ok).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
    const db = fakeAdmin({
      client: client({ sms_opted_out_at: STOP.last_stop_at, sms_opt_out_source: "twilio_stop" }),
      facts: { stamp_explained: true, keywords: [{ ...STOP, last_start_at: "2026-11-02T00:00:00Z" }] },
    });
    expect(await issueSmsConsentRequest(db, { ...requestArgs, send })).toEqual({ ok: true });
    expect(send).toHaveBeenCalledOnce();
  });
  it("emails the client a link naming the studio, and writes nothing", async () => {
    const admin = fakeAdmin({ client: client() });
    const sent: Array<{ to: string; subject: string; text: string; html: string; studioIdentity?: unknown }> = [];
    const r = await issueSmsConsentRequest(admin, { ...requestArgs, send: async (m) => (sent.push(m), { ok: true }) });
    expect(r).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to).toBe("client@example.test");
    expect(sent[0]!.subject).toBe("Glow Studio asks: may they text you about your appointments?");
    expect(sent[0]!.text).toMatch(/\/text-consent\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/);
    expect(sent[0]!.text).toContain("Nothing changes unless you agree");
    expect(admin.writes).toEqual([]);
    expect(admin.calls).toContain("sms_renewal_context");
    expect(admin.calls).not.toContain("renew_appointment_sms_consent");
  });
  it("refuses a client in another studio, an archived client, or one without an email or a textable number", async () => {
    const send = async () => ({ ok: true as const });
    const other = await issueSmsConsentRequest(fakeAdmin({ client: client({ studio_id: "other" }) }), { ...requestArgs, send });
    expect(other).toEqual({ ok: false, error: "Client not found in your studio." });
    expect(await issueSmsConsentRequest(fakeAdmin({ client: client({ archived_at: "2026-01-01" }) }), { ...requestArgs, send })).toEqual({
      ok: false,
      error: "Client not found in your studio.",
    });
    expect((await issueSmsConsentRequest(fakeAdmin({ client: client({ email: null }) }), { ...requestArgs, send })).ok).toBe(false);
    expect((await issueSmsConsentRequest(fakeAdmin({ client: client({ phone: "12" }) }), { ...requestArgs, send })).ok).toBe(false);
  });
});
describe("the email's wording, chosen per client when it is sent (owner decision, 6 Dec 2026)", () => {
  const RENEWAL_LINE_2 = "The wording of their texting agreement has changed, so they are asking you to agree again before any more texts are sent.";
  const FRESH_LINE_2 = "They need your agreement to text you under their current wording before any more texts are sent.";
  const PAUSED_LINE_4 = "Nothing changes unless you agree. Until then, appointment messages come by email. The link expires in 14 days.";
  const lines = (m: { text: string }) => m.text.split("\n\n");
  it("on the renewal list (an earlier recorded wording): the shipped wording", () => {
    const m = smsConsentRequestEmail(STUDIO.name, "https://example.test/text-consent/t", "renewal");
    expect(lines(m)[1]).toBe(RENEWAL_LINE_2);
    expect(lines(m)[3]).toBe(PAUSED_LINE_4);
    expect(m.text).not.toMatch(/continue/i);
  });
  it("no recorded wording: never says the wording 'has changed' (it was never recorded), and promises no texts", async () => {
    const { emails: [m] } = await emailedLink(fakeAdmin());
    expect(lines(m)[1]).toBe(FRESH_LINE_2);
    expect(lines(m)[3]).toBe(PAUSED_LINE_4);
    expect(m.text).not.toMatch(/has changed|continue/i);
    expect(m.html).not.toMatch(/has changed|continue/i);
  });
  it("a caller that names no kind gets the fresh wording, never 'has changed'", () => {
    const m = smsConsentRequestEmail("Glow Studio", "https://example.test/text-consent/t");
    expect(lines(m)[1]).toBe(FRESH_LINE_2);
    expect(m.text).not.toMatch(/has changed/i);
  });
});
describe("the client's own confirmation", () => {
  it("loads the studio and masked phone without exposing the email, revision or full number or recording on read", async () => {
    const db = fakeAdmin();
    const { token } = await emailedLink(db);
    const r = await loadSmsConsentRequest(db, token, NOW);
    expect(r).toEqual({ ok: true, studioId: STUDIO.id, studioDisplayName: STUDIO.name, maskedPhone: "ending in 0123", text: appointmentSmsConsentText(STUDIO.name), held: false });
    expect(JSON.stringify(r)).not.toMatch(/6045550123|client@example/);
    expect(JSON.stringify(r)).not.toContain(REVISION);
    expect(db.writes).toEqual([]);
  });
  it("the page has one intro that matches the fresh-consent email, and promises no continuing texts (option A: no grace window)", () => {
    const page = readFileSync("app/text-consent/[token]/page.tsx", "utf8");
    expect(page).not.toMatch(/graceLastDay|continue through/);
    expect(page).toMatch(/They need your\s+agreement under their current wording first\. Nothing changes unless you tick the box and save; until then, appointment\s+messages come by email\./);
    expect(page, "no claim that the wording changed for a missing binding").not.toMatch(/has\s+changed/);
  });
  it("expired and unsigned links neither name a studio nor query any client information", async () => {
    const { token } = await emailedLink(fakeAdmin());
    const db = fakeAdmin();
    const expired = new Date(NOW.getTime() + 15 * 86_400_000);
    for (const [link, now] of [[token, expired], ["forged.token", NOW]] as const) {
      expect(await loadSmsConsentRequest(db, link, now)).toEqual({ ok: false });
      expect((await confirmSmsConsentRequest(db, link, ACCEPT, now)).ok).toBe(false);
    }
    expect(db.calls).toEqual([]);
  });
  it("rechecks the signed subject, revision, sender, exact wording and STOP evidence at display and submit", async () => {
    const changes: Partial<RequestRows>[] = [
      { client: client({ phone: "(604) 555-0999" }) }, { client: client({ email: "other@example.test" }) },
      { client: client({ email: null }) }, { client: client({ archived_at: NOW.toISOString() }) },
      { client: client({ studio_id: REQUESTER }) }, { client: client({ id: REQUESTER }) }, { client: null },
      { client: client({ sms_opted_out_at: NOW.toISOString(), sms_opt_out_source: "practitioner" }) },
      { context: { revision: REQUESTER } }, { context: null }, { unavailable: "sms_renewal_context" },
      { facts: { keywords: [STOP] } }, { facts: { withdrawn: true } }, { facts: { keyring_gap: true } },
      { identityName: "Maple Texts" }, { legacy: true }, { sender: "+16045550198" }, { unavailable: "resolve_approved_studio_sms_sender" },
    ];
    for (const change of changes) {
      const db = fakeAdmin();
      const { token } = await emailedLink(db);
      expect((await loadSmsConsentRequest(db, token, NOW)).ok).toBe(true);
      Object.assign(db.rows, change);
      expect(await loadSmsConsentRequest(db, token, NOW), JSON.stringify(change)).toEqual({ ok: false });
      expect((await confirmSmsConsentRequest(db, token, ACCEPT, NOW)).ok).toBe(false);
      expect(db.writes).toEqual([]);
    }
  });
  it("a telephone or email changed away and back invalidates the first link even when the file looks identical", async () => {
    for (const contact of [{ phone: "(604) 555-0111" }, { email: "new@example.test" }]) {
      const db = fakeAdmin();
      const { token } = await emailedLink(db);
      db.rows.client = client(contact);
      db.rows.context = { revision: REQUESTER };
      expect(await loadSmsConsentRequest(db, token, NOW)).toEqual({ ok: false });
      db.rows.client = client();
      db.rows.context = { revision: STUDIO.id };
      expect(await loadSmsConsentRequest(db, token, NOW)).toEqual({ ok: false });
      expect((await confirmSmsConsentRequest(db, token, ACCEPT, NOW)).ok).toBe(false);
      expect(db.writes).toEqual([]);
      const replacement = await emailedLink(db);
      expect(await confirmSmsConsentRequest(db, replacement.token, ACCEPT, NOW)).toEqual({ ok: true });
      expect(db.writes[0].p_revision).toBe(STUDIO.id);
    }
  });
  it("a matching START after a stamped STOP permits a new choice and leaves the old link retired", async () => {
    const db = fakeAdmin();
    const before = await emailedLink(db);
    const stopped = { ...STOP, last_stop_at: NOW.toISOString(), stop_stands: true };
    db.rows.client = client({ sms_opted_out_at: stopped.last_stop_at, sms_opt_out_source: "twilio_stop" });
    db.rows.context = null;
    db.rows.facts = { stamp_explained: true, keywords: [stopped] };
    expect((await confirmSmsConsentRequest(db, before.token, ACCEPT, NOW)).ok).toBe(false);
    const afterStop = "66666666-6666-4666-8666-666666666666";
    db.rows.context = { revision: afterStop };
    // The ledger sequence decides which keyword came last even within one millisecond.
    db.rows.facts = { stamp_explained: true, keywords: [{ ...stopped, last_start_at: NOW.toISOString(), stop_stands: false }] };
    expect(await loadSmsConsentRequest(db, before.token, NOW)).toEqual({ ok: false });
    expect((await confirmSmsConsentRequest(db, before.token, ACCEPT, NOW)).ok).toBe(false);
    const fresh = await emailedLink(db);
    expect((await confirmSmsConsentRequest(db, fresh.token, { ...ACCEPT, ticked: false }, NOW)).ok).toBe(false);
    expect(db.writes).toEqual([]);
    expect(await confirmSmsConsentRequest(db, fresh.token, ACCEPT, NOW)).toEqual({ ok: true });
    expect(db.writes).toEqual([expect.objectContaining({ p_revision: afterStop, p_client_id: CLIENT_ID, p_source: "practitioner_requested" })]);
  });
  it.each([true, false])("only an affirmative choice records the exact wording once, older account %s", async (legacy) => {
    const db = fakeAdmin({ client: client({ email: " Client@example.test " }), legacy });
    const { emails, token } = await emailedLink(db);
    expect(emails[0].to).toBe("Client@example.test");
    const page = await loadSmsConsentRequest(db, token, NOW);
    const words = legacy ? heldConsentText(STUDIO.name) : appointmentSmsConsentText(STUDIO.name);
    expect(page).toMatchObject({ ok: true, text: words });
    const shown = smsConsentShown(words);
    expect(await confirmSmsConsentRequest(db, token, { ticked: false, shown }, NOW)).toEqual({
      ok: false, error: "Tick the box to agree, or close this page to leave things as they are.",
    });
    expect(await confirmSmsConsentRequest(db, token, { ticked: true, shown: smsConsentShown(appointmentSmsConsentText("Glow Studio Two")) }, NOW)).toEqual({
      ok: false, error: "This page is out of date. Reload it and try again.",
    });
    expect(db.writes).toEqual([]);
    expect(await confirmSmsConsentRequest(db, token, { ticked: true, shown }, NOW)).toEqual({ ok: true });
    expect(await loadSmsConsentRequest(db, token, NOW)).toEqual({ ok: false });
    expect((await confirmSmsConsentRequest(db, token, { ticked: true, shown }, NOW)).ok).toBe(false);
    expect(db.writes).toEqual([{
      p_studio_id: STUDIO.id, p_client_id: CLIENT_ID, p_phone: PHONE, p_email: "Client@example.test",
      p_phone_hashes: [{ key_id: "k1", hash: expect.stringMatching(/^[0-9a-f]{64}$/) }], p_key_ids: ["k1"],
      p_revision: REVISION, p_wording_text: smsConsentWording(words), p_wording_version: words.version,
      p_source: "practitioner_requested", p_session_id: null,
    }]);
    expect(db.calls.filter((fn) => fn === "renew_appointment_sms_consent")).toHaveLength(1);
    expect(db.calls.join(" ")).not.toMatch(/waitlist|record_sms_consent|record_sms_keyword/);
  });
  it("logs the signed requester only on a two-purpose commit, with no email, phone, link or revision", async () => {
    const audit = vi.spyOn(console, "log").mockImplementation(() => {});
    const db = fakeAdmin();
    const { token } = await emailedLink(db);
    audit.mockClear();
    expect((await confirmSmsConsentRequest(db, token, { ...ACCEPT, ticked: false }, NOW)).ok).toBe(false);
    for (const written of [0, 1]) {
      db.rows.written = written;
      expect((await confirmSmsConsentRequest(db, token, ACCEPT, NOW)).ok).toBe(false);
    }
    db.rows.unavailable = "renew_appointment_sms_consent";
    expect((await confirmSmsConsentRequest(db, token, ACCEPT, NOW)).ok).toBe(false);
    expect(audit).not.toHaveBeenCalled();
    db.rows.unavailable = undefined;
    db.rows.written = 2;
    expect(await confirmSmsConsentRequest(db, token, ACCEPT, NOW)).toEqual({ ok: true });
    expect(audit.mock.calls.map(([line]) => JSON.parse(line))).toEqual([
      { event: "sms_consent_request_confirmed", studioId: STUDIO.id, clientId: CLIENT_ID, requesterId: REQUESTER, timestamp: NOW.toISOString() },
    ]);
  });
});
describe("the client's page copy (Privacy C.2)", () => {
  const read = (f: string) => readFileSync(f, "utf8");
  it.each([true, false])("the saved choice does not promise delivery or undo STOP, START available %s", (startHelps) => {
    const done = renderToStaticMarkup(createElement(TextConsentDone, { studioName: STUDIO.name, startHelps, startNumber: null }));
    expect(done).toContain("Thank you. Glow Studio has your agreement.");
    expect(done).toContain("You may receive confirmations or reminders by text only if your studio has turned them on and can send texts to your number.");
    expect(done).toContain("Saving your choice does not undo a STOP.");
    expect(done).toContain("You can still get appointment messages by email. Reply STOP to any text to stop.");
    expect(done).not.toMatch(/can now text you|texts start|reply START to that number\./i);
    if (startHelps) {
      expect(done).toContain("If you previously stopped texts from this number, reply START to that studio’s number.");
      expect(done).toContain("If you stopped texts on two numbers, each needs its own START.");
    } else {
      expect(done).not.toContain("START");
    }
  });
  it("a dead link does not claim it was replaced", () => {
    const page = read("app/text-consent/[token]/page.tsx");
    expect(page).not.toMatch(/replaced/);
    expect(page).toContain("It may have expired, or the mobile number on your file may have changed. Ask your studio to send a new one.");
  });
  it("the page links the SMS terms next to the box", () => {
    expect(read("app/text-consent/[token]/TextConsentForm.tsx")).toMatch(/href="\/sms-terms"/);
  });
});
