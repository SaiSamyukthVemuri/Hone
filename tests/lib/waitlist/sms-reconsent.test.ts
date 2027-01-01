import { beforeEach, describe, expect, it } from "vitest";
import {
  confirmWaitlistReconsentCode,
  loadWaitlistReconsent,
  requestWaitlistReconsentCode,
  offerWaitlistReconsentLink,
  reconsentCheckResolver,
  reconsentPromote,
  reconsentStartResolver,
} from "@/lib/waitlist/sms-reconsent";
import { generateWaitlistReconsentToken, verifyWaitlistReconsentToken } from "@/lib/sms/waitlist-reconsent-token";
import { WAITLIST_SMS_RECONSENT_VERSION, waitlistSmsReconsentWording } from "@/lib/waitlist/sms-reconsent-copy";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";
const STUDIO = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const STORED = "(604) 555-0199";
const E164 = "+16045550199";
const NOW = new Date("2026-12-06T12:00:00Z");
const SENDER = "+16045550142";
const SENDER_SHOWN = "(604) 555-0142";
type State = { paused: boolean; nonce_used: boolean; email_only: boolean };
const db = {
  phone: STORED as string | null,
  consent: true,
  scope: "ordinary" as unknown,
  state: { paused: false, nonce_used: false, email_only: false } as State | null,
  begin: "ok" as unknown,
  record: "recorded" as unknown,
  senders: [{ messaging_service_sid: `MG${"1".repeat(32)}`, phone_number: SENDER }] as unknown,
  stateDelayMs: 0,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpc(fn: string, args: Record<string, unknown> = {}) {
    db.calls.push({ fn, args });
    if (fn === "client_sms_scope" && args.p_studio_id === STUDIO) return Promise.resolve({ data: db.scope, error: null });
    if (fn === "waitlist_sms_reconsent_entry") {
      const hit = db.phone !== null && args.p_studio_id === STUDIO && (args.p_entry_id === ENTRY || args.p_invitation_id === "inv-1");
      return Promise.resolve({ data: hit ? [{ entry_id: ENTRY, phone: db.phone, sms_consent: db.consent }] : [], error: null });
    }
    if (fn === "waitlist_sms_reconsent_state") {
      return new Promise<{ data: unknown; error: unknown }>((r) => setTimeout(() => r({ data: db.state, error: null }), db.stateDelayMs));
    }
    if (fn === "begin_waitlist_sms_reconsent") return Promise.resolve({ data: db.begin, error: null });
    if (fn === "record_waitlist_sms_reconsent") return Promise.resolve({ data: db.record, error: null });
    if (fn === "resolve_approved_studio_sms_sender") return Promise.resolve({ data: args.p_studio_id === STUDIO ? db.senders : [], error: null });
    return Promise.resolve({ data: null, error: { message: fn } });
  },
};
const readStudio = async (id: string) => (id === STUDIO ? { id, name: "Glow Studio" } : null);
const token = () => generateWaitlistReconsentToken({ studioId: STUDIO, entryId: ENTRY, phoneE164: E164, issuedAt: NOW });
const form = { ticked: true, renderedVersion: WAITLIST_SMS_RECONSENT_VERSION, renderedSender: SENDER_SHOWN, senderProof: undefined };
async function renderedAgreement(t: string) {
  const page = await loadWaitlistReconsent(db, readStudio, t, NOW);
  if (page.state !== "ready") throw new Error("Expected a usable agreement");
  return { ...form, renderedSender: page.senderNumber, senderProof: page.senderProof };
}
beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
  Object.assign(process.env, SMS_HASH_TEST_ENV);
  db.phone = STORED;
  process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO;
  db.state = { paused: false, nonce_used: false, email_only: false };
  db.consent = true;
  db.scope = "ordinary";
  db.begin = "ok";
  db.record = "recorded";
  db.senders = [{ messaging_service_sid: `MG${"1".repeat(32)}`, phone_number: SENDER }];
  db.stateDelayMs = 0;
  db.calls = [];
});
describe("the page", () => {
  it("a usable link shows the studio, its sending number, and the last four of the number on the entry, read now", async () => {
    expect(await loadWaitlistReconsent(db, readStudio, token(), NOW)).toEqual({
      state: "ready",
      studioId: STUDIO,
      studioName: "Glow Studio",
      senderNumber: SENDER_SHOWN,
      senderProof: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      lastFour: "0199",
    });
  });
  it("owner decision, 7 Dec: with no approved sending number (none, two, or an unreadable answer) there is nothing to agree to: dead page", async () => {
    for (const senders of [[], [{ messaging_service_sid: `MG${"1".repeat(32)}`, phone_number: SENDER }, { messaging_service_sid: `MG${"2".repeat(32)}`, phone_number: "+16045550143" }], null]) {
      db.senders = senders;
      expect(await loadWaitlistReconsent(db, readStudio, token(), NOW), JSON.stringify(senders)).toEqual({ state: "unavailable" });
    }
  });
  it("forged, expired, another studio's, or a number changed since the email: the same dead page, naming nobody", async () => {
    const forged = `${token().split(".")[0]}.AAAA`;
    const expired = generateWaitlistReconsentToken({ studioId: STUDIO, entryId: ENTRY, phoneE164: E164, issuedAt: new Date("2026-11-01T00:00:00Z") });
    const otherStudio = generateWaitlistReconsentToken({ studioId: "44444444-4444-4444-8444-444444444444", entryId: ENTRY, phoneE164: E164, issuedAt: NOW });
    for (const t of [forged, expired, otherStudio, "nonsense"]) {
      expect(await loadWaitlistReconsent(db, readStudio, t, NOW)).toEqual({ state: "unavailable" });
    }
    const t = token();
    db.phone = "(604) 555-0100";
    expect(await loadWaitlistReconsent(db, readStudio, t, NOW)).toEqual({ state: "unavailable" });
  });
  it("paused, a failed read or a spent link: dead page; there is no 'already on' page", async () => {
    for (const st of [{ paused: true }, { nonce_used: true }]) {
      db.state = { paused: false, nonce_used: false, email_only: false, ...st };
      expect(await loadWaitlistReconsent(db, readStudio, token(), NOW)).toEqual({ state: "unavailable" });
    }
    db.state = null;
    expect(await loadWaitlistReconsent(db, readStudio, token(), NOW)).toEqual({ state: "unavailable" });
  });
});
describe("the code request", () => {
  it("runs 0428's gate with the link's nonce hash and the hashed number, and resolves only on ok", async () => {
    const t = token();
    const resolve = reconsentStartResolver(db, readStudio, NOW, SENDER_SHOWN);
    expect(await resolve({ capability: t, studioId: STUDIO })).toEqual({ entryId: ENTRY, studioId: STUDIO, storedPhone: STORED });
    const begin = db.calls.find((c) => c.fn === "begin_waitlist_sms_reconsent")!.args;
    const v = verifyWaitlistReconsentToken(t, NOW);
    expect(v.ok && begin.p_nonce_hash).toBe(v.ok ? `\\x${v.nonceHash.toString("hex")}` : "");
    expect(JSON.stringify(begin)).not.toContain("5550199");
    for (const refusal of ["used", "paused", "not_found", "rate_limited", "invalid_input", "not_liftable", "already_on", "surprise", null]) {
      db.begin = refusal;
      expect(await resolve({ capability: t, studioId: STUDIO }), String(refusal)).toBeNull();
    }
  });
  it("a link presented for another studio resolves nothing and opens no attempt", async () => {
    db.calls = [];
    expect(await reconsentStartResolver(db, readStudio, NOW, SENDER_SHOWN)({ capability: token(), studioId: "other" })).toBeNull();
    expect(db.calls.some((c) => c.fn === "begin_waitlist_sms_reconsent")).toBe(false);
  });
});
describe("the record, after the provider approved the code", () => {
  it("owner decision, 7 Dec: the stored wording names the studio AND its sending number", async () => {
    const t = token();
    const target = await reconsentCheckResolver(db, readStudio, NOW, SENDER_SHOWN)({ capability: t, studioId: STUDIO });
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target!)).toBe("verified");
    const wording = String(db.calls.find((c) => c.fn === "record_waitlist_sms_reconsent")!.args.p_wording_text);
    expect(wording).toContain("Glow Studio");
    expect(wording).toContain(SENDER_SHOWN);
    expect(wording.replace(/\D/g, "")).toContain(SENDER.slice(2));
    db.calls = [];
    db.senders = [];
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target!)).toBe("refused");
    expect(db.calls.map((c) => c.fn)).not.toContain("record_waitlist_sms_reconsent");
  });
  it("checks a stale waitlist offer at each step, including after a code has been approved", async () => {
    const t = token();
    const authorization = { capability: t, studioId: STUDIO };
    const target = await reconsentCheckResolver(db, readStudio, NOW, SENDER_SHOWN)(authorization);
    expect(target).toMatchObject({ entryId: ENTRY, storedPhone: STORED });
    for (const scope of ["closed", null, { confirmations: true, reminder_24h: true, reminder_2h: true }]) {
      db.scope = scope;
      expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toBeNull();
      expect(await loadWaitlistReconsent(db, readStudio, t, NOW)).toEqual({ state: "email_only", studioName: "Glow Studio" });
      expect(await reconsentStartResolver(db, readStudio, NOW, SENDER_SHOWN)(authorization)).toBeNull();
      expect(await reconsentCheckResolver(db, readStudio, NOW, SENDER_SHOWN)(authorization)).toBeNull();
      expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target!)).toBe("refused");
    }
    expect(db.calls.map((c) => c.fn)).not.toContain("begin_waitlist_sms_reconsent");
    expect(db.calls.map((c) => c.fn)).not.toContain("record_waitlist_sms_reconsent");
  });

  it("stores the exact wording and version, and is the only thing an approval does", async () => {
    const t = token();
    const target = await reconsentCheckResolver(db, readStudio, NOW, SENDER_SHOWN)({ capability: t, studioId: STUDIO });
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target!)).toBe("verified");
    const rec = db.calls.find((c) => c.fn === "record_waitlist_sms_reconsent")!.args;
    expect(rec).toMatchObject({
      p_studio_id: STUDIO,
      p_entry_id: ENTRY,
      p_expected_phone: STORED,
      p_wording_text: waitlistSmsReconsentWording("Glow Studio", SENDER_SHOWN),
      p_wording_version: WAITLIST_SMS_RECONSENT_VERSION,
    });
    expect(db.calls.map((c) => c.fn)).not.toContain("mark_waitlist_mobile_verified");
  });
  it("every refusal is a refusal, an unreadable answer is unavailable", async () => {
    const t = token();
    const target = { entryId: ENTRY, storedPhone: STORED };
    for (const r of ["used", "number_changed", "no_attempt", "stopped_since", "not_found", "no_sender", "sender_changed", "invalid_input"]) {
      db.record = r;
      expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target), r).toBe("refused");
    }
    db.record = "not_liftable";
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target)).toBe("unavailable");
    db.record = "surprise";
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target)).toBe("unavailable");
    db.record = "recorded";
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)({ entryId: ENTRY, storedPhone: "(604) 555-0100" })).toBe("refused");
  });
});
describe("review: the consent recorded names the number the page showed", () => {
  it("unsigned form details do not start or confirm verification", async () => {
    let runs = 0;
    const verify = (async () => (runs++, { ok: true })) as never;
    const t = token();
    const deps = { db, readStudio, headers: new Headers(), now: NOW };
    expect(await requestWaitlistReconsentCode({ ...deps, runStart: verify }, t, form)).toEqual({ ok: false, reason: "stale_page" });
    expect(await confirmWaitlistReconsentCode({ ...deps, runCheck: verify }, t, { ...form, code: "123456" })).toEqual({ ok: false, reason: "stale_page" });
    expect(runs).toBe(0);
  });
  it("a loaded agreement proof is scoped to the link and expires with it", async () => {
    let runs = 0;
    const verify = (async () => (runs++, { ok: true })) as never;
    const deps = { db, readStudio, headers: new Headers(), now: NOW };
    const t = token();
    const posted = await renderedAgreement(t);
    const otherStudioLink = generateWaitlistReconsentToken({ studioId: "44444444-4444-4444-8444-444444444444", entryId: ENTRY, phoneE164: E164, issuedAt: NOW });
    for (const otherLink of [token(), otherStudioLink]) {
      expect(await requestWaitlistReconsentCode({ ...deps, runStart: verify }, otherLink, posted)).toEqual({ ok: false, reason: "stale_page" });
    }
    expect(await confirmWaitlistReconsentCode({ ...deps, now: new Date("2026-12-20T12:00:00Z"), runCheck: verify }, t, {
      ...posted, code: "123456",
    })).toEqual({ ok: false, reason: "stale_page" });
    expect(runs).toBe(0);
  });
  it("after an approved sender changes a stale agreement opens no new attempt and cannot be recorded", async () => {
    const t = token();
    const original = await renderedAgreement(t);
    db.senders = [{ messaging_service_sid: `MG${"2".repeat(32)}`, phone_number: "+16045550199" }];
    expect(await reconsentStartResolver(db, readStudio, NOW, original.renderedSender)({ capability: t, studioId: STUDIO })).toBeNull();
    expect(await reconsentCheckResolver(db, readStudio, NOW, original.renderedSender)({ capability: t, studioId: STUDIO })).toBeNull();
    expect(db.calls.map((c) => c.fn)).not.toContain("begin_waitlist_sms_reconsent");
    expect(db.calls.map((c) => c.fn)).not.toContain("record_waitlist_sms_reconsent");
  });
  it("a sending number changed between viewing the page and entering the code records nothing", async () => {
    const t = token();
    const target = await reconsentCheckResolver(db, readStudio, NOW, SENDER_SHOWN)({ capability: t, studioId: STUDIO });
    db.senders = [{ messaging_service_sid: `MG${"2".repeat(32)}`, phone_number: "+16045550199" }];
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target!)).toBe("refused");
    expect(db.calls.map((c) => c.fn)).not.toContain("record_waitlist_sms_reconsent");
  });
  it("the wording sent to 0428 is built from the number shown, so 0428's sender_changed check reads what the client saw", async () => {
    const t = token();
    const target = await reconsentCheckResolver(db, readStudio, NOW, SENDER_SHOWN)({ capability: t, studioId: STUDIO });
    expect(await reconsentPromote(db, readStudio, t, NOW, SENDER_SHOWN)(target!)).toBe("verified");
    const call = db.calls.find((c) => c.fn === "record_waitlist_sms_reconsent")!;
    expect(call.args.p_wording_text).toBe(waitlistSmsReconsentWording("Glow Studio", SENDER_SHOWN));
  });
  it("a confirm without the shown number is an out-of-date page, and checks no code", async () => {
    let ran = 0;
    const runCheck = (async () => (ran++, { ok: true })) as never;
    for (const renderedSender of [undefined, null, ""]) {
      expect(
        await confirmWaitlistReconsentCode({ db, readStudio, headers: new Headers(), now: NOW, runCheck }, token(), {
          ...form,
          renderedSender,
          code: "123456",
        }),
      ).toEqual({ ok: false, reason: "stale_page" });
    }
    expect(ran).toBe(0);
  });
});
describe("the email link", () => {
  it("offered to every entry that said Yes to texts, whatever its STOP state; never to a No; the link carries no number", async () => {
    const link = await offerWaitlistReconsentLink(db, { studioId: STUDIO, invitationId: "inv-1" }, NOW);
    expect(link).toMatch(/^https?:\/\/[^/]+\/waitlist-texts\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(link).not.toContain("0199");
    db.state = { paused: true, nonce_used: false, email_only: false };
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toBeNull();
    db.state = { paused: false, nonce_used: false, email_only: true };
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).not.toBeNull();
    db.consent = false;
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toBeNull();
  });
  it("a slow or failed read is no link, never an error", async () => {
    db.stateDelayMs = 50;
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW, 5)).toBeNull();
    db.stateDelayMs = 0;
    db.state = null;
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toBeNull();
    db.phone = null;
    expect(await offerWaitlistReconsentLink(db, { studioId: STUDIO, entryId: ENTRY }, NOW)).toBeNull();
  });
});
describe("the two steps", () => {
  const deps = () => ({ db, readStudio, headers: new Headers(), now: NOW });
  it("an unticked box or an out-of-date page sends no code and records nothing", async () => {
    let ran = 0;
    const runStart = (async () => (ran++, { ok: true })) as never;
    const runCheck = (async () => (ran++, { ok: true })) as never;
    expect(await requestWaitlistReconsentCode({ ...deps(), runStart }, token(), { ...form, ticked: false })).toEqual({ ok: false, reason: "not_ticked" });
    expect(await requestWaitlistReconsentCode({ ...deps(), runStart }, token(), { ...form, renderedVersion: "old" })).toEqual({ ok: false, reason: "stale_page" });
    expect(await confirmWaitlistReconsentCode({ ...deps(), runCheck }, token(), { ...form, ticked: false, code: "123456" })).toEqual({ ok: false, reason: "not_ticked" });
    expect(await confirmWaitlistReconsentCode({ ...deps(), runCheck }, token(), { ...form, code: "abc" })).toEqual({ ok: false, reason: "failed" });
    expect(ran).toBe(0);
  });
  it("the code request uses the shared Verify flow and gives the same acknowledgement for a refusal", async () => {
    const seen: unknown[] = [];
    const runStart = (async (auth: unknown, resolve: (a: unknown) => Promise<unknown>) => {
      seen.push(auth, await resolve(auth));
      return { ok: true };
    }) as never;
    const t = token();
    const ok = await renderedAgreement(t);
    expect(await requestWaitlistReconsentCode({ ...deps(), runStart }, t, ok)).toEqual({ ok: true });
    expect(seen).toEqual([{ capability: t, studioId: STUDIO }, { entryId: ENTRY, studioId: STUDIO, storedPhone: STORED }]);
    for (const code of ["not_proved", "no_destination", "unavailable"]) {
      const refused = (async () => ({ ok: false, code })) as never;
      expect(await requestWaitlistReconsentCode({ ...deps(), runStart: refused }, t, ok)).toEqual({ ok: true });
    }
  });
  it("the code check passes the re-consent record as the promote step, never the default", async () => {
    let promote: unknown;
    const runCheck = (async (...a: unknown[]) => ((promote = a[5]), { ok: true })) as never;
    const t = token();
    expect(await confirmWaitlistReconsentCode({ ...deps(), runCheck }, t, { ...await renderedAgreement(t), code: " 123456 " })).toEqual({ ok: true });
    expect(typeof promote).toBe("function");
  });
});
