import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { buildTermsNoticeEmail, TERMS_NOTICE_SUBJECT } from "@/lib/email/templates/terms-notice";
import { termsNoticePhrase } from "@/lib/legal/terms-notice-phrase";
import { EARLIER_PRIVACY_PATH } from "@/lib/legal/policy-dates";
import { appliesTo, EXCLUDED, isAgain, mailboxOf, noticeLabel, planTermsNotice, stillToSend, termsNoticeStop, toDecide, wrongPlace, type EarlierNotice, type AccountFact, type RecipientRules, type StudioFact } from "@/lib/legal/terms-notice";

const owner = (email: string, over: Partial<AccountFact> = {}): AccountFact => ({ user_id: "u-" + email, email, role: "owner", active: true, confirmed: true, blocked: false, first_name: null, display_name: "Ana Example", accepted_on: "2026-05-01", left_out: null, ...over });
const studio = (name: string, people: AccountFact[], over: Partial<StudioFact> = {}): StudioFact => ({ id: "s-" + name, name, arrangement: null, invited: false, people, ...over });
const LIVE: RecipientRules = { live: true, staff: ["operator@studio-owner.ca"], allowed: () => true };
const plan = (studios: StudioFact[], rules = LIVE, today = "2026-12-24") => planTermsNotice(studios, [], rules, today, "2026-12-24");
const notice = (email: string, state: EarlierNotice["state"], over: Partial<EarlierNotice> = {}): EarlierNotice => ({ id: "n-" + email, version: "2026-12-24", userId: "u-" + email, recipient: email, state, errorCode: null, providerId: null, sentOn: null, ...over });
const planWith = (studios: StudioFact[], notices: EarlierNotice[]) => planTermsNotice(studios, notices, LIVE, "2026-12-24", "2026-12-24");
const reasons = (studios: StudioFact[], rules = LIVE) => plan(studios, rules).excluded.map((row) => row.reason);

describe("who gets the email", () => {
  it("an active owner with a confirmed address, whatever the arrangement except internal", () => {
    for (const arrangement of [null, "complimentary", "grandfathered", "free_until"]) {
      const p = plan([studio("Real", [owner("a@studio.ca")], { arrangement })]);
      expect(p.recipients.map((r) => r.email)).toEqual(["a@studio.ca"]);
      expect(p.excluded).toEqual([]);
    }
  });

  it.each([
    ["internal agreement", studio("X", [owner("a@studio.ca")], { arrangement: "internal" }), EXCLUDED.internal],
    ["admin list", studio("X", [owner("Operator@studio-owner.ca")]), EXCLUDED.staff],
    ["hone.care", studio("X", [owner("someone@hone.care")]), EXCLUDED.staff],
    ["test address", studio("X", [owner("delivered@resend.dev")]), EXCLUDED.test],
    ["closed studio", studio("X", [owner("a@studio.ca", { active: false })]), EXCLUDED.closed],
    ["nobody at all", studio("X", []), EXCLUDED.closed],
    ["not joined", studio("X", [], { invited: true }), EXCLUDED.invited],
    ["blocked login", studio("X", [owner("a@studio.ca", { blocked: true })]), EXCLUDED.blocked],
    ["never confirmed", studio("X", [owner("a@studio.ca", { confirmed: false })]), EXCLUDED.unconfirmed],
    ["no address", studio("X", [owner("", { email: null })]), EXCLUDED.unconfirmed],
  ])("not: %s, and the reason is shown", (_name, one, reason) => {
    expect(plan([one]).recipients).toEqual([]);
    expect(reasons([one])).toEqual([reason]);
  });

  it("an owner who left is listed, and the one who stayed gets it", () => {
    const p = plan([studio("X", [owner("left@studio.ca", { active: false }), owner("stays@studio.ca")])]);
    expect(p.recipients.map((r) => r.email)).toEqual(["stays@studio.ca"]);
    expect(p.excluded).toEqual([{ studio: "X", email: "left@studio.ca", reason: EXCLUDED.left }]);
  });

  it("everybody who works there: practitioners and receptionists too, once for each address, and the owner's letter for whoever owns a studio", () => {
    const team = (email: string, role: string, over: Partial<AccountFact> = {}) => owner(email, { role, ...over });
    const p = plan([
      studio("One", [owner("a@studio.ca"), team("pat@studio.ca", "practitioner"), team("rae@studio.ca", "receptionist"), team("gone@studio.ca", "receptionist", { active: false })]),
      studio("Two", [owner("b@studio.ca"), team("a@studio.ca", "practitioner"), team("Pat@studio.ca", "practitioner")]),
    ]);
    expect(p.recipients.map((r) => [r.email, r.isOwner, r.studios])).toEqual([["a@studio.ca", true, ["One", "Two"]], ["b@studio.ca", true, ["Two"]], ["pat@studio.ca", false, ["One", "Two"]], ["rae@studio.ca", false, ["One"]]]);
    expect(p.excluded).toEqual([{ studio: "One", email: "gone@studio.ca", reason: EXCLUDED.left }]);
  });

  it("the team of a studio whose owner has not joined yet still gets it, and the open invitation is named", () => {
    const p = plan([studio("X", [owner("pat@studio.ca", { role: "practitioner" })], { invited: true })]);
    expect(p.recipients.map((r) => r.email)).toEqual(["pat@studio.ca"]);
    expect(p.excluded.map((row) => row.reason)).toEqual([EXCLUDED.invited]);
  });

  it("one email for an owner of several studios, also when one of them is internal", () => {
    const p = plan([studio("One", [owner("a@studio.ca")]), studio("Two", [owner("A@Studio.ca")]), studio("Ours", [owner("a@studio.ca")], { arrangement: "internal" })]);
    expect(p.recipients).toHaveLength(1);
    expect(p.recipients[0].studios).toEqual(["One", "Two"]);
    expect(p.excluded.map((row) => row.studio)).toEqual(["Ours"]);
  });

  it("a name that looks like a demo is marked for a person to decide, but not when the owner also has a real studio", () => {
    expect(plan([studio("Demo Studio", [owner("a@studio.ca")])]).recipients[0].looksLikeTest).toBe(true);
    expect(plan([studio("Contest Beauty", [owner("a@studio.ca")])]).recipients[0].looksLikeTest).toBe(false);
    expect(plan([studio("Demo Studio", [owner("a@studio.ca")]), studio("Real", [owner("a@studio.ca")])]).recipients[0].looksLikeTest).toBe(false);
  });

  it("another site may write only to its approved test addresses", () => {
    const rules = { ...LIVE, live: false, allowed: (email: string) => email === "delivered@resend.dev" };
    const p = plan([studio("X", [owner("a@studio.ca")]), studio("Y", [owner("delivered@resend.dev")])], rules);
    expect(p.recipients.map((r) => r.email)).toEqual(["delivered@resend.dev"]);
    expect(p.excluded[0].reason).toBe(EXCLUDED.site);
  });

  it("an answer that is final or unknown takes the address off the list to send to", () => {
    const states = ["pending", "sending", "sent", "delivered", "failed", "bounced", "uncertain"] as const;
    const p = planTermsNotice(states.map((s) => studio(s, [owner(s + "@studio.ca")])), states.map((state) => notice(state + "@studio.ca", state)), LIVE, "2026-12-24", "2026-12-24");
    expect(stillToSend(p, true).map((r) => r.email)).toEqual(["pending@studio.ca"]);
    expect(states.map((state) => noticeLabel({ state, errorCode: null }).label)).toEqual(["Not sent yet", "Sending", "Sent", "Delivered", "Refused", "Bounced", "Unknown"]);
  });

  it("names the day 31 days after the sending day, so a later email never shortens anybody's notice", () => {
    const later = (today: string) => plan([studio("X", [owner("a@studio.ca")])], LIVE, today);
    expect(later("2026-12-24").appliesFrom).toBe("January 24, 2027");
    expect(later("2027-01-10").appliesFrom).toBe("February 10, 2027");
    expect(later("2027-01-10").fingerprint).not.toBe(later("2026-12-24").fingerprint);
  });

  it("each person has a day of their own, and without an email that went out there is none", () => {
    const day = (state: EarlierNotice["state"], sentOn: string | null = "2027-01-10") => appliesTo(planWith([studio("X", [owner("a@studio.ca")])], [notice("a@studio.ca", state, { sentOn })]).recipients[0]);
    expect([day("sent"), day("delivered"), day("sent", "2026-12-24")]).toEqual(["February 10, 2027", "February 10, 2027", "January 24, 2027"]);
    for (const state of ["pending", "sending", "failed", "bounced", "uncertain"] as const) expect(day(state), state).toBeNull();
    expect(appliesTo(plan([studio("X", [owner("a@studio.ca")])]).recipients[0])).toBeNull();
  });

  it("the fingerprint changes with a person, a name and an earlier email", () => {
    const base = plan([studio("X", [owner("a@studio.ca")])]).fingerprint;
    expect(plan([studio("X", [owner("a@studio.ca")])]).fingerprint).toBe(base);
    expect(plan([studio("X", [owner("b@studio.ca")])]).fingerprint).not.toBe(base);
    expect(plan([studio("X", [owner("a@studio.ca", { display_name: "Bea" })])]).fingerprint).not.toBe(base);
  });
});

describe("a choice to leave somebody out", () => {
  const person = (left_out: boolean | null, name = "Private One") => plan([studio(name, [owner("a@studio.ca", { left_out })])]);
  it("comes from the database, so a page that is loaded again keeps it", () => {
    expect(stillToSend(person(true), true)).toEqual([]);
    expect(stillToSend(person(null), true)).toHaveLength(1);
  });
  it("beats the guess from the name, in both directions", () => {
    expect(person(null, "Demo Studio").recipients[0].leftOut).toBe(true);
    expect(person(false, "Demo Studio").recipients[0].leftOut).toBe(false);
    expect(person(true).recipients[0].leftOut).toBe(true);
  });
  it("is part of the fingerprint", () => {
    expect(new Set([person(true).fingerprint, person(false).fingerprint])).toHaveProperty("size", 2);
  });
});

describe("who accepted on or after the publish day", () => {
  const joined = (accepted_on: string | null, left_out: boolean | null = null) => plan([studio("X", [owner("a@studio.ca", { accepted_on, left_out })])]);
  it.each([["2026-12-23", false], ["2026-12-24", true], ["2026-12-25", true], [null, true]] as const)("accepted on %s: starts as left out %s, with the day", (day, late) => {
    expect(joined(day).recipients[0]).toMatchObject({ acceptedOn: day, acceptedLate: late, leftOut: late });
    expect(stillToSend(joined(day), true)).toHaveLength(late ? 0 : 1);
    expect(joined(day).excluded).toEqual([]);
  });
  it("a saved choice includes them, takes them out again, and is part of the fingerprint", () => {
    expect(stillToSend(joined("2026-12-25", false), true)).toHaveLength(1);
    expect(stillToSend(joined("2026-12-25", true), true)).toEqual([]);
    expect(joined("2026-12-25", false).fingerprint).not.toBe(joined("2026-12-25").fingerprint);
  });
  it("on the publish day itself somebody has to decide, also about a day Hone did not save; before and after it nobody has to", () => {
    for (const [day, open] of [["2026-12-23", 0], ["2026-12-24", 1], [null, 1], ["2026-12-25", 0]] as const) expect(toDecide(joined(day)), String(day)).toHaveLength(open);
    for (const choice of [true, false]) expect(toDecide(joined("2026-12-24", choice))).toEqual([]);
  });
  it("one mailbox with an older and a later login is written to at the older one", () => {
    const p = plan([studio("New", [owner("jane+a@mail.ca", { accepted_on: "2026-12-25" })]), studio("Old", [owner("jane+b@mail.ca")])]);
    expect(p.recipients).toHaveLength(1);
    expect(p.recipients[0]).toMatchObject({ email: "jane+b@mail.ca", acceptedLate: false, leftOut: false, sameMailbox: ["jane+a@mail.ca"] });
  });
  it("of two later logins the included one is written to, and a choice on a closed login includes nobody", () => {
    const late = { accepted_on: "2026-12-25" };
    expect(plan([studio("A", [owner("jane+a@mail.ca", late)]), studio("B", [owner("jane+b@mail.ca", { ...late, left_out: false })])]).recipients[0]).toMatchObject({ email: "jane+b@mail.ca", leftOut: false });
    expect(plan([studio("A", [owner("jane+a@mail.ca", late), owner("jane+b@mail.ca", { blocked: true, left_out: false })])]).recipients[0].leftOut).toBe(true);
  });
});

describe("one person, one email", () => {
  it("folds case and what follows a plus sign, and nothing else", () => {
    expect(["Jane+a@Mail.ca ", "jane+@mail.ca", "jane@mail.ca", "+jane@mail.ca", "ja.ne@mail.ca"].map(mailboxOf)).toEqual(["jane@mail.ca", "jane@mail.ca", "jane@mail.ca", "+jane@mail.ca", "ja.ne@mail.ca"]);
  });
  const two = (left: Partial<AccountFact> = {}) => [studio("A", [owner("jane+b@mail.ca")]), studio("B", [owner("jane+a@mail.ca", left)])];
  it("two plus addresses of one mailbox are one recipient, and the other address is named", () => {
    const [r, ...rest] = plan(two()).recipients;
    expect(rest).toEqual([]);
    expect(r).toMatchObject({ email: "jane+a@mail.ca", sameMailbox: ["jane+b@mail.ca"], studios: ["A", "B"], userIds: ["u-jane+a@mail.ca", "u-jane+b@mail.ca"] });
    expect(plan(two({ left_out: true })).recipients[0].leftOut).toBe(true);
  });
  it("an email to one of the two addresses counts for both, and one that waits keeps its address", () => {
    expect(stillToSend(planWith(two(), [notice("jane+b@mail.ca", "sent")]), true)).toEqual([]);
    expect(planWith(two(), [notice("jane+b@mail.ca", "pending")]).recipients[0].email).toBe("jane+b@mail.ca");
  });
  it.each([{ blocked: true }, { active: false }, { confirmed: false }])("a login of the mailbox that is out of the list (%o) and was left out is shown as the cause, and the choice covers it", (over) => {
    const p = plan([studio("Open", [owner("jane+b@mail.ca")]), studio("Closed", [owner("jane+a@mail.ca", { ...over, left_out: true })])]);
    expect(p.recipients).toHaveLength(1);
    expect(p.recipients[0]).toMatchObject({ email: "jane+b@mail.ca", leftOut: true, leftOutAs: ["jane+a@mail.ca"], userIds: ["u-jane+a@mail.ca", "u-jane+b@mail.ca"] });
  });
  it("a row that gave way to a newer text counts for nothing, and one that went out beats one that waits", () => {
    const one = [studio("X", [owner("a@studio.ca")])];
    expect(planWith(one, [notice("a@studio.ca", "failed", { errorCode: "replaced" }), notice("a@studio.ca", "failed", { errorCode: "replaced", version: "2026-12-10" })]).recipients[0]).toMatchObject({ earlier: null, otherDay: null });
    for (const order of [["pending", "sent"], ["sent", "pending"]] as const) {
      expect(stillToSend(planWith(one, [notice("a@studio.ca", order[0], { id: "1" }), notice("a@studio.ca", order[1], { id: "2" })]), true)).toEqual([]);
    }
  });
  it("a plus address of Hone's own staff is Hone's own", () => {
    expect(reasons([studio("X", [owner("operator+studio@studio-owner.ca")])])).toEqual([EXCLUDED.staff]);
  });
  it("an owner who changed the address since does not get a second one", () => {
    const p = planWith([studio("X", [owner("new@studio.ca", { user_id: "u-1" })])], [notice("old@studio.ca", "sent", { userId: "u-1" })]);
    expect(p.recipients[0].earlier?.recipient).toBe("old@studio.ca");
    expect(stillToSend(p, true)).toEqual([]);
  });
});

describe("when the publish day has moved", () => {
  const old = (state: EarlierNotice["state"]) => planWith([studio("X", [owner("a@studio.ca")]), studio("Y", [owner("b@studio.ca")])], [notice("a@studio.ca", state, { version: "2026-12-10" })]);
  it.each(["sending", "sent", "delivered", "uncertain"] as const)("who may have the earlier email (%s) is shown and skipped without a clear choice", (state) => {
    const p = old(state);
    expect(p.recipients[0].otherDay).toMatchObject({ version: "2026-12-10", state });
    expect(stillToSend(p, false).map((r) => r.email)).toEqual(["b@studio.ca"]);
    expect(stillToSend(p, true)).toHaveLength(2);
  });
  it.each(["pending", "failed", "bounced"] as const)("who did not get the earlier one (%s) is shown and gets this one", (state) => {
    const p = old(state);
    expect(p.recipients[0].otherDay?.state).toBe(state);
    expect(isAgain(p.recipients[0])).toBe(false);
    expect(stillToSend(p, false)).toHaveLength(2);
  });
  it("the words to type name the second emails", () => {
    expect([termsNoticePhrase(1, "2026-12-24"), termsNoticePhrase(5, "2026-12-24", 4)]).toEqual(["SEND 1 NOTICE 2026-12-24", "SEND 5 NOTICES 2026-12-24 4 AGAIN"]);
  });
});

describe("the first line", () => {
  const first = (over: Partial<AccountFact>) => plan([studio("X", [owner("a@studio.ca", over)])]).recipients[0].firstName;
  it("uses a plain first name and nothing else", () => {
    expect(first({ first_name: "Zoë" })).toBe("Zoë");
    expect(first({ display_name: "Anne-Marie O’Neil" })).toBe("Anne-Marie");
    for (const display_name of ["a@studio.ca", "Dr. Ana", "[click](https://bad.example)", "**Ana**", "", null]) expect(first({ display_name }), String(display_name)).toBeNull();
  });
});

describe("the email", () => {
  const letter = (isOwner: boolean) => buildTermsNoticeEmail({ firstName: "Ana", appliesFrom: "January 24, 2027", isOwner });
  const mail = letter(true);
  it.each([mail, letter(false)])("is plain: no image, no script, no style from elsewhere, and links only to the hone.care pages it names", (mail) => {
    expect(mail.subject).toBe(TERMS_NOTICE_SUBJECT);
    expect(mail.html).not.toMatch(/<img|<script|<link|<iframe|url\(|src=/i);
    const pages = [...(mail.text === letter(true).text ? ["https://hone.care/sms-terms/2026-11-22"] : []), "https://hone.care/terms", `https://hone.care${EARLIER_PRIVACY_PATH}`, "https://hone.care/terms/2026-11-22-corrected", "https://hone.care/privacy/2026-11-22-corrected"];
    expect([...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1])).toEqual(pages);
    expect([...mail.text.matchAll(/https?:\/\/\S+/g)].map((m) => m[0])).toEqual(pages);
  });
  it.each([mail, letter(false)])("says the same in both forms, and nothing is left to fill in", (mail) => {
    const flat = (s: string) => s.replace(/\s+/g, " ").trim();
    const fromHtml = mail.html.replace(/^[\s\S]*?<body[^>]*>/, "").replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
    expect(flat(fromHtml).replace(/ ([.,])/g, "$1")).toBe(flat(mail.text.replace(/^- /gm, "")).replace(/ ([.,])/g, "$1"));
    expect(mail.text).not.toMatch(/\[|\]|\*\*|undefined|null/);
    expect(mail.text.startsWith("Hi Ana,\n\nWe’re updating Hone’s Terms of Service and Privacy Policy.")).toBe(true);
    expect(buildTermsNoticeEmail({ firstName: null, appliesFrom: "x", isOwner: true }).text.startsWith("Hi,\n")).toBe(true);
  });
  it("keeps the points the owner asked for", () => {
    for (const words of ["It is not notice that complimentary access is ending.", "It is not notice that the 0.5% platform fee is starting.", "If you do not agree,", "You don’t need to do anything else.", "Confidentiality. Section 7.2 no longer says that our personnel are bound by confidentiality obligations. It now says that we treat Client Data as confidential and give access only to people who need it to operate, secure or support Hone."]) expect(mail.text).toContain(words);
    expect(mail.text.match(/January 24, 2027/g)).toHaveLength(3);
  });
  it("the team's letter names the day, asks for no money and offers nothing only an owner can do", () => {
    const { text } = letter(false);
    expect(text.match(/January 24, 2027/g)).toHaveLength(3);
    expect(text).toContain("Only the studio’s owner can agree to a paid plan or a fee.");
    expect(text).not.toMatch(/export your data|close your studio|your studio keeps|charge you/i);
  });
  it("uses the fee's one name and no long dash", () => {
    for (const { text } of [mail, letter(false)]) expect(text).not.toMatch(/transaction fee|\u{2014}/u);
  });
});

describe("when sending is possible", () => {
  const on = { HONE_TERMS_NOTICE_ENABLED: "true", VERCEL_ENV: "production" };
  const stop = (over: Partial<Parameters<typeof termsNoticeStop>[0]> = {}) => termsNoticeStop({ env: on, live: true, hasMail: true, today: "2026-12-24", publishedOn: "2026-12-24", ...over });
  it("is off unless the setting is exactly true", () => {
    for (const value of [undefined, "", "false", "TRUE", "1", "on"]) expect(stop({ env: { HONE_TERMS_NOTICE_ENABLED: value } })).toBe("off");
    expect(stop()).toBeNull();
  });
  it("with the live address only from the live deployment; another site may send from its own", () => {
    for (const VERCEL_ENV of [undefined, "", "development"]) {
      expect(stop({ env: { ...on, VERCEL_ENV } })).toBe("not_live");
      expect(stop({ env: { ...on, VERCEL_ENV }, live: false })).toBeNull();
    }
    expect([wrongPlace({ VERCEL_ENV: "production" }, true), wrongPlace({ VERCEL_ENV: "preview" }, false)]).toEqual([null, "preview"]);
  });
  it("never on a preview, without mail, or before the publish day", () => {
    expect(stop({ env: { ...on, VERCEL_ENV: "preview" } })).toBe("preview");
    expect(stop({ hasMail: false })).toBe("no_mail");
    expect(stop({ publishedOn: "[publish date]" })).toBe("no_day");
    expect(stop({ today: "2026-12-23" })).toBe("too_early");
    for (const today of ["2026-12-25", "2026-12-26", "2027-03-01"]) expect(stop({ today })).toBeNull();
  });
});

describe("nothing but the Admin page starts it", () => {
  it("no other file in the app names the sender", () => {
    const root = path.resolve(__dirname, "../../..");
    const files = ["app", "lib", "components", "scripts"].flatMap((dir) => readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" }).filter((f) => /\.(tsx?|mjs|js)$/.test(f)).map((f) => path.join(dir, f)));
    const users = files.filter((f) => /terms-notice-server|queue_terms_notices/.test(readFileSync(path.join(root, f), "utf8"))).sort();
    // The readiness command only looks whether the database has the command.
    expect(users).toEqual(["app/admin/terms-notice/actions.ts", "app/admin/terms-notice/page.tsx", "scripts/launch-readiness.mjs"]);
  });
});
