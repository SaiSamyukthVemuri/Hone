import { beforeEach, describe, expect, it } from "vitest";
import {
  chooseWaitlistEmailOnly,
  loadWaitlistReconsent,
  offerWaitlistReconsentLink,
  requestWaitlistReconsentCode,
} from "@/lib/waitlist/sms-reconsent";
import { generateWaitlistReconsentToken, verifyWaitlistReconsentToken } from "@/lib/sms/waitlist-reconsent-token";
import {
  WAITLIST_SMS_RECONSENT_VERSION,
  waitlistEmailOnlyWording,
  waitlistSmsCodeRequestedMessage,
  waitlistSmsReconsentDisclosure,
  waitlistSmsReconsentEmailLine,
  waitlistTextsStartStep,
} from "@/lib/waitlist/sms-reconsent-copy";
import { SMS_HASH_TEST_ENV } from "@/tests/stubs/sms-hash-test-env";

const STUDIO = "22222222-2222-4222-8222-222222222222";
const ENTRY = "33333333-3333-4333-8333-333333333333";
const STORED = "(604) 555-0199";
const E164 = "+16045550199";
const NOW = new Date("2026-12-07T12:00:00Z");
const SENDER = "+16045550142";
const SENDER_SHOWN = "(604) 555-0142";

const db = {
  state: {} as Record<string, unknown>,
  scope: "ordinary" as unknown,
  emailOnly: "recorded" as unknown,
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpc(fn: string, args: Record<string, unknown> = {}) {
    db.calls.push({ fn, args });
    if (fn === "client_sms_scope" && args.p_studio_id === STUDIO) return Promise.resolve({ data: db.scope, error: null });
    if (fn === "waitlist_sms_reconsent_entry") {
      const hit = args.p_studio_id === STUDIO && (args.p_entry_id === ENTRY || args.p_invitation_id === "inv-1");
      return Promise.resolve({ data: hit ? [{ entry_id: ENTRY, phone: STORED, sms_consent: true }] : [], error: null });
    }
    if (fn === "waitlist_sms_reconsent_state") return Promise.resolve({ data: db.state, error: null });
    if (fn === "begin_waitlist_sms_reconsent") return Promise.resolve({ data: "ok", error: null });
    if (fn === "record_waitlist_sms_email_only") return Promise.resolve({ data: db.emailOnly, error: null });
    if (fn === "resolve_approved_studio_sms_sender") {
      return Promise.resolve({ data: [{ messaging_service_sid: `MG${"1".repeat(32)}`, phone_number: SENDER }], error: null });
    }
    return Promise.resolve({ data: null, error: { message: fn } });
  },
};
const readStudio = async (id: string) => (id === STUDIO ? { id, name: "Glow Studio" } : null);
const token = () => generateWaitlistReconsentToken({ studioId: STUDIO, entryId: ENTRY, phoneE164: E164, issuedAt: NOW });

const base = { paused: false, nonce_used: false, email_only: false };
const SUPPRESSION_SHAPES: Array<Record<string, unknown>> = [
  base,
  { ...base, liftable: true, lifted: false },
  { ...base, liftable: false, lifted: false },
  { ...base, liftable: true, lifted: true },
];

beforeEach(() => {
  process.env.APPOINTMENT_SIGNING_SECRET = "x".repeat(48);
  process.env.HONE_SMS_STUDIO_ALLOWLIST = STUDIO;
  Object.assign(process.env, SMS_HASH_TEST_ENV);
  db.state = { ...base };
  db.scope = "ordinary";
  db.emailOnly = "recorded";
  db.calls = [];
});

describe("owner decision, 7 Dec: the page offers both choices in plain words", () => {
  it("texts: text START to the studio's exact number, then verify", () => {
    const step = waitlistTextsStartStep("Glow Studio", SENDER_SHOWN);
    expect(step).toContain(`START to ${SENDER_SHOWN}`);
    expect(step).toMatch(/code/);
  });
  it("email only: invitations by email, the place on the waitlist unchanged", () => {
    const words = waitlistEmailOnlyWording("Glow Studio");
    expect(words).toMatch(/email/i);
    expect(words).toMatch(/not by text/i);
    expect(words).toMatch(/place/i);
  });
  it("no line says, or implies, that this number sent STOP", () => {
    const all = [
      ...waitlistSmsReconsentDisclosure("Glow Studio", SENDER_SHOWN),
      waitlistTextsStartStep("Glow Studio", SENDER_SHOWN),
      waitlistEmailOnlyWording("Glow Studio"),
      waitlistSmsReconsentEmailLine("Glow Studio"),
    ].join("\n");
    expect(all).not.toMatch(/earlier|turned off|opted out|opt-out|back on|could not text/i);
  });
  it("the same code-request guidance sets expectations without claiming a code was sent", () => {
    const message = waitlistSmsCodeRequestedMessage(SENDER_SHOWN);
    expect(message).toContain("If a code arrives");
    expect(message).toContain(`START to ${SENDER_SHOWN}`);
    expect(message).toContain("email only");
    expect(message).not.toMatch(/on its way|was sent/i);
  });
});

describe("the answer is identical whether or not the phone is suppressed", () => {
  it("the page", async () => {
    const pages = [];
    const link = token();
    for (const s of SUPPRESSION_SHAPES) {
      db.state = s;
      pages.push(await loadWaitlistReconsent(db, readStudio, link, NOW));
    }
    expect(pages[0]).toEqual({ state: "ready", studioId: STUDIO, studioName: "Glow Studio", senderNumber: SENDER_SHOWN, senderProof: expect.any(String), lastFour: "0199" });
    for (const p of pages) expect(p).toEqual(pages[0]);
  });
  it("the email link", async () => {
    const links = [];
    for (const s of SUPPRESSION_SHAPES) {
      db.state = s;
      links.push(await offerWaitlistReconsentLink(db, { studioId: STUDIO, invitationId: "inv-1" }, NOW));
    }
    expect(links[0]).toMatch(/\/waitlist-texts\//);
    for (const l of links) expect(l === null).toBe(false);
  });
  it("the code request: a code sent and a code refused for a suppressed phone read the same", async () => {
    const link = token();
    const page = await loadWaitlistReconsent(db, readStudio, link, NOW);
    if (page.state !== "ready") throw new Error("Expected a usable agreement");
    const ok = { ticked: true, renderedVersion: WAITLIST_SMS_RECONSENT_VERSION, renderedSender: page.senderNumber, senderProof: page.senderProof };
    const deps = { db, readStudio, headers: new Headers(), now: NOW };
    const sent = await requestWaitlistReconsentCode({ ...deps, runStart: (async () => ({ ok: true })) as never }, link, ok);
    const refused = await requestWaitlistReconsentCode(
      { ...deps, runStart: (async () => ({ ok: false, code: "not_proved" })) as never },
      link,
      ok,
    );
    expect(sent).toEqual({ ok: true });
    expect(refused).toEqual(sent);
  });
});

describe("choosing email only", () => {
  it("still lets a client withdraw by a current link during a scope read outage", async () => {
    const t = token();
    db.scope = null;
    expect(await loadWaitlistReconsent(db, readStudio, t, NOW)).toEqual({ state: "email_only", studioName: "Glow Studio" });
    expect(await chooseWaitlistEmailOnly({ db, readStudio, now: NOW }, t, { renderedVersion: WAITLIST_SMS_RECONSENT_VERSION })).toEqual({ ok: true });
    expect(db.calls.filter((c) => c.fn === "record_waitlist_sms_email_only")).toHaveLength(1);
    expect(db.calls.map((c) => c.fn)).not.toContain("begin_waitlist_sms_reconsent");
  });
  it("stores texts off for this entry, with the wording shown, keyed by the link", async () => {
    const t = token();
    expect(await chooseWaitlistEmailOnly({ db, readStudio, now: NOW }, t, { renderedVersion: WAITLIST_SMS_RECONSENT_VERSION })).toEqual({ ok: true });
    const call = db.calls.find((c) => c.fn === "record_waitlist_sms_email_only")!.args;
    const v = verifyWaitlistReconsentToken(t, NOW);
    expect(call).toMatchObject({
      p_studio_id: STUDIO,
      p_entry_id: ENTRY,
      p_expected_phone: STORED,
      p_wording_text: waitlistEmailOnlyWording("Glow Studio"),
      p_wording_version: WAITLIST_SMS_RECONSENT_VERSION,
    });
    expect(v.ok && call.p_nonce_hash).toBe(v.ok ? `\\x${v.nonceHash.toString("hex")}` : "");
  });
  it("an out-of-date page or a refused write changes nothing and says so", async () => {
    expect(await chooseWaitlistEmailOnly({ db, readStudio, now: NOW }, token(), { renderedVersion: "old" })).toEqual({ ok: false, reason: "stale_page" });
    expect(db.calls.some((c) => c.fn === "record_waitlist_sms_email_only")).toBe(false);
    for (const r of ["used", "number_changed", "not_found", "no_sender", "invalid_input", "surprise", null]) {
      db.emailOnly = r;
      expect(await chooseWaitlistEmailOnly({ db, readStudio, now: NOW }, token(), { renderedVersion: WAITLIST_SMS_RECONSENT_VERSION }), String(r)).toEqual({
        ok: false,
        reason: "failed",
      });
    }
  });
});
