import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { readiness, US_SETTINGS } from "../../scripts/sms-us-account-readiness.mjs";
// @ts-expect-error -- a plain .mjs operator script with no type declarations
import { runStep, STEPS } from "../../scripts/sms-us-account-check.mjs";
import { CA_ACCOUNT_SID, US_ACCOUNT_ENV, US_ACCOUNT_SID, US_AUTH_TOKEN } from "../fixtures/us-twilio-account";
import { usAccountProblem, usNotificationEmail, usPrimaryProfileSid } from "@/lib/sms/twilio-account";

// Fakes only: no request ever leaves the process.
const PROFILE = `BU${"a".repeat(32)}`;
const EMAIL = "texting@hone.test";
const ENV = { ...US_ACCOUNT_ENV, TWILIO_ACCOUNT_SID: CA_ACCOUNT_SID, TWILIO_US_PRIMARY_PROFILE_SID: PROFILE, TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: EMAIL };
const NUMBER = "+18445550123";
const PHONE = "+12125550188";
const VALUES = [US_ACCOUNT_SID, US_AUTH_TOKEN, PROFILE, EMAIL];

function twilio(state: { bought?: boolean; status?: string | null; http?: number } = {}) {
  const posts: Array<{ path: string; form: Record<string, string> }> = [];
  const gets: string[] = [];
  const fetchImpl = vi.fn(async (url: string, init: { method: string; body?: string }) => {
    const { pathname } = new URL(url);
    if (init.method === "POST") posts.push({ path: pathname, form: Object.fromEntries(new URLSearchParams(init.body)) });
    else gets.push(pathname);
    if (state.http) return new Response("{}", { status: state.http });
    const answer = () => {
      if (pathname.endsWith("/IncomingPhoneNumbers.json")) {
        if (init.method === "POST") return { sid: `PN${"1".repeat(32)}`, phone_number: NUMBER };
        return { incoming_phone_numbers: state.bought ? [{ sid: `PN${"1".repeat(32)}`, phone_number: NUMBER }] : [] };
      }
      if (pathname.includes("/AvailablePhoneNumbers/")) return { available_phone_numbers: [{ phone_number: NUMBER }] };
      if (pathname.endsWith("/Verifications")) return { verifications: state.status ? [{ status: state.status, edit_allowed: false }] : [] };
      if (pathname.endsWith("/Messages.json")) return { sid: `SM${"1".repeat(32)}` };
      if (pathname.includes("/ComplianceInquiries/")) return { inquiry_id: "inq_1", inquiry_session_token: "tok_1", customer_id: "c" };
      if (pathname.includes("/CustomerProfiles/")) return { status: "twilio-approved" };
      return { status: "active", type: "Full" };
    };
    return new Response(JSON.stringify(answer()), { status: 200 });
  });
  return { fetchImpl, posts, gets };
}
const run = async (step: string, t: ReturnType<typeof twilio>, answers: string[] = [], env: Record<string, string> = ENV) => {
  const ask = vi.fn(async () => answers.shift() ?? "");
  const showForm = vi.fn(async () => undefined);
  const out = (await runStep(step, { env, fetchImpl: t.fetchImpl, ask, showForm })) as { ok: boolean; line: string };
  for (const value of [...VALUES, NUMBER, PHONE, "tok_1"]) expect(out.line).not.toContain(value);
  return { ...out, ask, showForm };
};

describe("sms-us-account-readiness: names only", () => {
  it("says present, absent or malformed, and never a value", () => {
    const out = readiness({ ...ENV, TWILIO_US_AUTH_TOKEN: "short", TWILIO_US_SENDING_ENABLED: "TRUE", HONE_SMS_PROVISIONING_LIVE: "true" });
    expect(out).toEqual({ ok: false, lines: [
      "TWILIO_US_ACCOUNT_SID: present", "TWILIO_US_AUTH_TOKEN: malformed", "TWILIO_US_PRIMARY_PROFILE_SID: present", "TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: present",
      "TWILIO_US_REGISTRATION_ENABLED: off", "TWILIO_US_SENDING_ENABLED: off (only exactly true opens it)", "HONE_SMS_PROVISIONING_LIVE: remove it, it is no longer used.",
    ] });
    expect(readiness(ENV).ok).toBe(true);
    expect(readiness({}).lines.join()).toContain("TWILIO_US_ACCOUNT_SID: absent");
  });
  it("two equal account ids, or no Canadian id to compare with, is never ready", () => {
    expect(readiness({ ...ENV, TWILIO_ACCOUNT_SID: US_ACCOUNT_SID })).toMatchObject({ ok: false, lines: expect.arrayContaining(["STOP: the US account is the Canadian account, so the US side stays closed."]) });
    for (const TWILIO_ACCOUNT_SID of ["", "AC1"]) expect(readiness({ ...ENV, TWILIO_ACCOUNT_SID })).toMatchObject({ ok: false, lines: expect.arrayContaining([expect.stringContaining("Enter the Canadian account id too")]) });
  });
  it("judges each value as the application does", () => {
    const [sid, token, profile, email] = US_SETTINGS as Array<{ ok: (v: string) => boolean }>;
    for (const v of [US_ACCOUNT_SID, "AC1", CA_ACCOUNT_SID]) expect(sid.ok(v)).toBe(usAccountProblem({ ...US_ACCOUNT_ENV, TWILIO_US_ACCOUNT_SID: v }) !== "malformed");
    for (const v of [US_AUTH_TOKEN, "short"]) expect(token.ok(v)).toBe(usAccountProblem({ ...US_ACCOUNT_ENV, TWILIO_US_AUTH_TOKEN: v }) !== "malformed");
    for (const v of [PROFILE, "BU1"]) expect(profile.ok(v)).toBe(usPrimaryProfileSid({ TWILIO_US_PRIMARY_PROFILE_SID: v }) !== null);
    for (const v of [EMAIL, "no"]) expect(email.ok(v)).toBe(usNotificationEmail({ TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL: v }) !== null);
  });
});

describe("sms-us-account-check", () => {
  it("makes no request without good settings, for the Canadian account, or for an unknown step", async () => {
    const t = twilio();
    expect((await run("account", t, [], {})).ok).toBe(false);
    expect((await run("account", t, [], { ...ENV, TWILIO_ACCOUNT_SID: US_ACCOUNT_SID })).ok).toBe(false);
    expect((await run("account", t, [], { ...ENV, TWILIO_ACCOUNT_SID: "" })).line).toContain("Enter TWILIO_ACCOUNT_SID");
    expect((await run("everything", t)).ok).toBe(false);
    expect(t.fetchImpl).not.toHaveBeenCalled();
  });
  it("account and answer only read; the two session steps submit nothing; none asks for a yes", async () => {
    const t = twilio({ bought: true, status: "IN_REVIEW" });
    expect(await run("account", t)).toMatchObject({ ok: true, line: "Account: active, Full. Primary profile: twilio-approved. Check number: bought." });
    expect(await run("answer", t)).toMatchObject({ ok: true, line: "Twilio's answer: IN_REVIEW." });
    expect(t.posts).toEqual([]);
    for (const step of ["profile-session", "open-form"]) {
      const out = await run(step, t);
      expect([out.ok, out.ask.mock.calls.length, out.showForm.mock.calls.length]).toEqual([true, 0, 0]);
    }
    expect(t.posts.map((p) => p.path)).toEqual(["/v1/ComplianceInquiries/Customers/Initialize", "/v1/ComplianceInquiries/Tollfree/Initialize"]);
  });
  it.each([
    ["buy-number", { bought: false }, [""]],
    ["buy-number", { bought: false }, ["yes"]],
    ["submit", { bought: true }, ["Yes, submit the form for the number ending 9999"]],
    ["owner-text", { bought: true, status: "TWILIO_APPROVED" }, [PHONE, "yes"]],
  ])("%s without the exact words does nothing (%j)", async (step, state, answers) => {
    const t = twilio(state);
    const out = await run(step, t, [...answers]);
    expect(out).toMatchObject({ ok: false, line: "Those are not the exact words. Nothing was bought, submitted or sent." });
    expect(t.posts).toEqual([]);
    expect(out.showForm).not.toHaveBeenCalled();
  });
  it("buys one number with the exact words, and never a second", async () => {
    const t = twilio({ bought: false });
    expect(await run("buy-number", t, ["Yes, buy one US toll-free number"])).toMatchObject({ ok: true });
    expect(t.posts).toEqual([{ path: `/2010-04-01/Accounts/${US_ACCOUNT_SID}/IncomingPhoneNumbers.json`, form: { PhoneNumber: NUMBER, FriendlyName: "hone-us-account-check" } }]);
    const again = twilio({ bought: true });
    const out = await run("buy-number", again, ["Yes, buy one US toll-free number"]);
    expect(out).toMatchObject({ ok: false });
    expect(out.ask).not.toHaveBeenCalled();
    expect(again.posts).toEqual([]);
  });
  it("submit opens the form for the owner; the script itself files nothing", async () => {
    const t = twilio({ bought: true });
    const out = await run("submit", t, ["Yes, submit the form for the number ending 0123"]);
    expect(out.showForm).toHaveBeenCalledWith({ sessionId: "inq_1", sessionToken: "tok_1" });
    expect(t.posts.map((p) => p.path)).toEqual(["/v1/ComplianceInquiries/Tollfree/Initialize"]);
  });
  it("one text to the owner's phone, and only from an approved number", async () => {
    const words = [PHONE, "Yes, send one text to my phone ending 0188"];
    const waiting = twilio({ bought: true, status: "IN_REVIEW" });
    expect((await run("owner-text", waiting, [...words])).ok).toBe(false);
    expect(waiting.posts).toEqual([]);
    const t = twilio({ bought: true, status: "TWILIO_APPROVED" });
    expect((await run("owner-text", t, [...words])).ok).toBe(true);
    expect(t.posts).toHaveLength(1);
    expect(t.posts[0]!.form).toMatchObject({ To: PHONE, From: NUMBER });
  });
  it("Twilio's limit on sessions (HTTP 500) is one request, never a loop", async () => {
    const t = twilio({ http: 500 });
    expect(await run("profile-session", t)).toMatchObject({ ok: false, line: "Twilio answered HTTP 500. Nothing was tried again." });
    expect(t.fetchImpl).toHaveBeenCalledTimes(1);
  });
  it("every step that costs or submits says so, and the script needs a person at a terminal", () => {
    expect(Object.entries(STEPS as Record<string, string>).filter(([, what]) => /needs the owner's yes/.test(what)).map(([name]) => name)).toEqual(["buy-number", "submit", "owner-text"]);
    expect(readFileSync("scripts/sms-us-account-check.mjs", "utf8")).toContain("!process.stdin.isTTY");
  });
});
