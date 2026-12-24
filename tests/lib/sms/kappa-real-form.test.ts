import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openProfileForm, openTollFreeForm, readRealAccount, realFormState, type RealFormSetup } from "@/lib/sms/kappa-real-form";

const US = "AC" + "2".repeat(32);
const CANADIAN = "AC" + "1".repeat(32);
const PRIMARY = "BU" + "3".repeat(32);
const NUMBER = "+18445550142";
const DRAFT = `tri1.us1.trusthub.${US}.customer.BU${"4".repeat(32)}`;
const ENV = {
  KAPPA_FORM_ENABLED: "true",
  KAPPA_FORM_STUDIO_ID: "11111111-2222-4333-8444-555555555555",
  KAPPA_FORM_ACCOUNT_SID: US,
  KAPPA_FORM_AUTH_TOKEN: "a".repeat(32),
  KAPPA_FORM_PRIMARY_PROFILE_SID: PRIMARY,
  KAPPA_FORM_NOTIFICATION_EMAIL: "forms@example.test",
  KAPPA_FORM_CANADIAN_ACCOUNT_SID: CANADIAN,
};
const setup = (): RealFormSetup => {
  const state = realFormState(ENV);
  if (state.kind !== "ready") throw new Error(state.kind);
  return state.setup;
};

const sent: Array<{ method: string; url: string; body: string }> = [];
let answers: Record<string, { status?: number; body: unknown }>;
beforeEach(() => {
  vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "true");
  sent.length = 0;
  answers = {
    Accounts: { body: { sid: US, owner_account_sid: US, type: "Full", status: "active", friendly_name: "Hone US" } },
    CustomerProfiles: { body: { sid: PRIMARY, status: "twilio-approved" } },
    TollFree: { body: { incoming_phone_numbers: [{ phone_number: NUMBER }, { phone_number: "+16045550100" }] } },
    Initialize: { body: { inquiry_id: "inq_1", inquiry_session_token: "token-1", customer_id: DRAFT, registration_id: "r" } },
  };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    sent.push({ method: String(init.method), url, body: String(init.body ?? "") });
    const key = ["Initialize", "TollFree", "CustomerProfiles", "Accounts"].find((part) => url.includes(part))!;
    return new Response(JSON.stringify(answers[key]!.body), { status: answers[key]!.status ?? 200 });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("when the real form is there at all", () => {
  it("off unless this is Kappa and its own switch is exactly true", () => {
    expect(realFormState(ENV).kind).toBe("ready");
    for (const value of [undefined, "", "TRUE", "1"]) expect(realFormState({ ...ENV, KAPPA_FORM_ENABLED: value })).toEqual({ kind: "off" });
    vi.stubEnv("KAPPA_OWNER_ACCEPTANCE", "");
    expect(realFormState(ENV)).toEqual({ kind: "off" });
  });
  it("names each missing or malformed value, never its content", () => {
    for (const name of Object.keys(ENV).filter((n) => n !== "KAPPA_FORM_ENABLED")) {
      expect(realFormState({ ...ENV, [name]: undefined })).toEqual({ kind: "incomplete", names: [name] });
      expect(realFormState({ ...ENV, [name]: "wrong" })).toEqual({ kind: "incomplete", names: [name] });
    }
  });
  it("stops when the US id is the Canadian one, in any letter case", () => {
    const id = "AC" + "ab".repeat(16);
    expect(realFormState({ ...ENV, KAPPA_FORM_ACCOUNT_SID: id, KAPPA_FORM_CANADIAN_ACCOUNT_SID: "AC" + "AB".repeat(16) })).toEqual({ kind: "same_account" });
  });
});

describe("what goes out", () => {
  const API = `https://api.twilio.com/2010-04-01/Accounts/${US}`;
  const TRUST = "https://trusthub.twilio.com/v1";
  const ALLOWED = [
    `GET ${API}.json`,
    `GET ${API}/IncomingPhoneNumbers/TollFree.json?PageSize=20`,
    `GET ${TRUST}/CustomerProfiles/${PRIMARY}`,
    `POST ${TRUST}/ComplianceInquiries/Customers/${DRAFT}/Initialize`,
    `POST ${TRUST}/ComplianceInquiries/Customers/Initialize`,
    `POST ${TRUST}/ComplianceInquiries/Tollfree/Initialize`,
  ];
  it("every way through the file makes these six requests and no other", async () => {
    expect(await readRealAccount(setup())).toEqual({ ok: true, account: { name: "Hone US", subaccount: false, primaryProfile: "twilio-approved", tollFreeNumbers: [NUMBER] } });
    expect(await openProfileForm(setup(), null)).toEqual({ ok: true, sessionId: "inq_1", sessionToken: "token-1", customerId: DRAFT });
    await openProfileForm(setup(), DRAFT);
    expect(await openTollFreeForm(setup(), NUMBER)).toEqual({ ok: true, sessionId: "inq_1", sessionToken: "token-1" });
    expect([...new Set(sent.map((r) => `${r.method} ${r.url}`))].sort()).toEqual([...ALLOWED].sort());
    expect([...new Set(sent.map((r) => r.body))].sort()).toEqual([
      "",
      `PrimaryProfileSid=${PRIMARY}&NotificationEmail=forms%40example.test`,
      `TollfreePhoneNumber=%2B18445550142&NotificationEmail=forms%40example.test`,
    ].sort());
  });
  it("the file has one request, two methods, those addresses, and none of Hone's buying or sending code", () => {
    const code = readFileSync("lib/sms/kappa-real-form.ts", "utf8");
    expect(code.match(/fetch\(/g)).toHaveLength(1);
    expect([...new Set(code.match(/"(GET|POST|PUT|PATCH|DELETE)"/g))].sort()).toEqual(['"GET"', '"POST"']);
    expect(code.match(/method: "POST"/g)).toHaveLength(2);
    expect(code.match(/https:\/\/[a-z.]+/g)?.sort()).toEqual(["https://api.twilio.com", "https://trusthub.twilio.com"]);
    expect([...code.matchAll(/from "([^"]+)"/g)].map((m) => m[1])).toEqual(["./kappa-simulation", "./provider/types"]);
    const actions = readFileSync("app/(app)/settings/integrations/text-messaging/kappa-real-form-actions.ts", "utf8");
    expect(actions).not.toMatch(/fetch\(|sms\/provider|sms\/twilio|createAdminClient/);
  });
  it("a draft of another account, or a made-up one, is never resumed", async () => {
    for (const draft of ["nonsense", DRAFT.replace(US, CANADIAN), `${DRAFT}/../../x`]) {
      sent.length = 0;
      await openProfileForm(setup(), draft);
      expect(sent.at(-1)!.url).toBe(`${TRUST}/ComplianceInquiries/Customers/Initialize`);
    }
  });
});

describe("what stops it before a form is asked for", () => {
  const noForm = () => expect(sent.filter((r) => r.method === "POST")).toEqual([]);
  it.each([
    ["the Canadian account's subaccount", { owner_account_sid: CANADIAN }, "canadian_account"],
    ["another account", { sid: "AC" + "9".repeat(32) }, "not_this_account"],
    ["a trial account", { type: "Trial" }, "trial_account"],
    ["a closed account", { status: "closed" }, "not_active"],
  ])("%s", async (_name, over, reason) => {
    Object.assign(answers.Accounts!.body as object, over);
    expect(await openProfileForm(setup(), null)).toMatchObject({ ok: false, reason });
    expect(await openTollFreeForm(setup(), NUMBER)).toMatchObject({ ok: false, reason });
    noForm();
  });
  it("a wrong token, no answer, and a number the account does not own", async () => {
    expect(await openTollFreeForm(setup(), "+18445550199")).toEqual({ ok: false, reason: "not_owned" });
    answers.Accounts = { status: 401, body: { code: 20003 } };
    expect(await openProfileForm(setup(), null)).toEqual({ ok: false, reason: "sign_in_refused", status: 401, code: 20003 });
    vi.stubGlobal("fetch", async () => Promise.reject(new Error("down")));
    expect(await openProfileForm(setup(), null)).toMatchObject({ ok: false, reason: "no_answer" });
    noForm();
  });
  it("a subaccount may not be able to read Hone's main profile: that is shown, not hidden, and does not stop the form", async () => {
    Object.assign(answers.Accounts!.body as object, { owner_account_sid: "AC" + "5".repeat(32) });
    answers.CustomerProfiles = { status: 404, body: {} };
    expect(await readRealAccount(setup())).toMatchObject({ ok: true, account: { subaccount: true, primaryProfile: null } });
    expect(await openProfileForm(setup(), null)).toMatchObject({ ok: true });
  });
  it("Twilio's refusal of a form is told with its code", async () => {
    answers.Initialize = { status: 400, body: { code: 21653, message: "no" } };
    expect(await openProfileForm(setup(), null)).toEqual({ ok: false, reason: "form_refused", status: 400, code: 21653 });
    answers.Initialize = { status: 409, body: {} };
    expect(await openTollFreeForm(setup(), NUMBER)).toMatchObject({ ok: false, reason: "already_decided" });
  });
});
