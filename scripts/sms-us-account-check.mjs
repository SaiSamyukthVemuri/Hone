#!/usr/bin/env node
// Security: every paid or submitting step needs exact words typed by a person at a terminal.
import { createInterface } from "node:readline/promises";
import { canadianIdMissing, sameAccount, US_SETTINGS } from "./sms-us-account-readiness.mjs";

const API = "https://api.twilio.com/2010-04-01";
const TRUSTHUB = "https://trusthub.twilio.com/v1";
const MESSAGING = "https://messaging.twilio.com/v1";
const CHECK_NUMBER = "hone-us-account-check";
const TIMEOUT_MS = 15_000;

export const STEPS = {
  account: "free. Reads the account and Hone's primary profile",
  "profile-session": "free. Opens one business profile session and submits nothing. It leaves an unfinished draft in Twilio",
  "buy-number": "COSTS MONEY, needs the owner's yes. Buys one toll-free number, billed every month until it is released",
  "open-form": "free. Opens that number's form session and submits nothing",
  submit: "SUBMITS, needs the owner's yes. Shows the form on this computer; the owner fills it in and sends it to Twilio",
  answer: "free. Reads Twilio's answer",
  "owner-text": "COSTS MONEY, needs the owner's yes. One text to the owner's own phone, only after approval. Hone does not see a STOP reply to it; Twilio blocks that phone itself",
};

const last4 = (e164) => e164.slice(-4);
class Stop extends Error {}
const stop = (why) => {
  throw new Stop(why);
};

function client(env, fetchImpl) {
  const sid = env.TWILIO_US_ACCOUNT_SID;
  const authorization = `Basic ${Buffer.from(`${sid}:${env.TWILIO_US_AUTH_TOKEN}`).toString("base64")}`;
  return async (url, form) => {
    let res;
    try {
      res = await fetchImpl(url, {
        method: form ? "POST" : "GET",
        headers: { Authorization: authorization, Accept: "application/json", ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}) },
        ...(form ? { body: new URLSearchParams(form).toString() } : {}),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return stop("Twilio did not answer. Nothing was tried again. Run the free step 'account' or 'answer' before repeating anything.");
    }
    if (!res.ok) return stop(`Twilio answered HTTP ${res.status}. Nothing was tried again.`);
    return res.json();
  };
}

async function checkNumber(call, sid) {
  const body = await call(`${API}/Accounts/${sid}/IncomingPhoneNumbers.json?FriendlyName=${CHECK_NUMBER}&PageSize=5`);
  if (!Array.isArray(body?.incoming_phone_numbers)) stop("The account's numbers could not be read.");
  if (body.incoming_phone_numbers.length > 1) stop("There is more than one check number. Look in the Twilio Console.");
  const [found] = body.incoming_phone_numbers;
  return found ? { e164: found.phone_number, sid: found.sid } : null;
}

async function verification(call, number) {
  const body = await call(`${MESSAGING}/Tollfree/Verifications?TollfreePhoneNumberSid=${number.sid}&PageSize=2`);
  return body?.verifications?.[0] ?? null;
}

const formSession = (call, env, number) =>
  call(`${TRUSTHUB}/ComplianceInquiries/Tollfree/Initialize`, { TollfreePhoneNumber: number.e164, NotificationEmail: env.TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL.trim() });

export async function runStep(step, { env, fetchImpl, ask, showForm }) {
  if (!Object.hasOwn(STEPS, step)) return { ok: false, line: `Choose one step: ${Object.keys(STEPS).join(", ")}.` };
  const bad = US_SETTINGS.filter(({ name, ok }) => !env[name] || !ok(env[name])).map(({ name }) => name);
  if (bad.length > 0) return { ok: false, line: `Missing or malformed: ${bad.join(", ")}. No request was made.` };
  if (canadianIdMissing(env)) return { ok: false, line: "Enter TWILIO_ACCOUNT_SID, the Canadian account id, too. No request was made." };
  if (sameAccount(env)) return { ok: false, line: "The US account is the Canadian account. No request was made." };
  const sid = env.TWILIO_US_ACCOUNT_SID;
  const call = client(env, fetchImpl);
  const owner = async (words) => {
    const typed = await ask(`${STEPS[step]}.\nTo go on, type exactly: ${words}\n> `);
    if (typed !== words) stop("Those are not the exact words. Nothing was bought, submitted or sent.");
  };
  const owned = async () => (await checkNumber(call, sid)) ?? stop("There is no check number yet. Run buy-number first.");
  try {
    if (step === "account") {
      const account = await call(`${API}/Accounts/${sid}.json`);
      const profileSid = env.TWILIO_US_PRIMARY_PROFILE_SID.trim();
      const profile = await call(`${TRUSTHUB}/CustomerProfiles/${profileSid}`);
      const ok = account.status === "active" && account.type === "Full" && profile.status === "twilio-approved";
      return { ok, line: `Account: ${account.status}, ${account.type}. Primary profile: ${profile.status}. Check number: ${(await checkNumber(call, sid)) ? "bought" : "none"}.` };
    }
    if (step === "profile-session") {
      const out = await call(`${TRUSTHUB}/ComplianceInquiries/Customers/Initialize`, {
        PrimaryProfileSid: env.TWILIO_US_PRIMARY_PROFILE_SID.trim(),
        NotificationEmail: env.TWILIO_US_TOLLFREE_NOTIFICATION_EMAIL.trim(),
      });
      return { ok: Boolean(out.inquiry_id && out.inquiry_session_token && out.customer_id), line: "A business profile session opened. Nothing was submitted." };
    }
    if (step === "buy-number") {
      if (await checkNumber(call, sid)) stop("The check number is already bought. No second one is bought.");
      await owner("Yes, buy one US toll-free number");
      const list = await call(`${API}/Accounts/${sid}/AvailablePhoneNumbers/US/TollFree.json?SmsEnabled=true&PageSize=1`);
      const number = list?.available_phone_numbers?.[0]?.phone_number;
      if (typeof number !== "string") stop("Twilio has no toll-free number to offer now.");
      const bought = await call(`${API}/Accounts/${sid}/IncomingPhoneNumbers.json`, { PhoneNumber: number, FriendlyName: CHECK_NUMBER });
      return { ok: true, line: `Bought the number ending ${last4(bought.phone_number)}. It is billed until you release it in the Twilio Console.` };
    }
    const number = await owned();
    if (step === "open-form") {
      const out = await formSession(call, env, number);
      return { ok: Boolean(out.inquiry_id && out.inquiry_session_token), line: `The form for the number ending ${last4(number.e164)} opened. Nothing was submitted.` };
    }
    if (step === "submit") {
      await owner(`Yes, submit the form for the number ending ${last4(number.e164)}`);
      const out = await formSession(call, env, number);
      if (!out.inquiry_id || !out.inquiry_session_token) stop("Twilio opened no form.");
      await showForm({ sessionId: out.inquiry_id, sessionToken: out.inquiry_session_token });
      return { ok: true, line: "The form is closed. Run the step 'answer' to see what Twilio has." };
    }
    const filed = await verification(call, number);
    if (step === "answer") return { ok: Boolean(filed), line: filed ? `Twilio's answer: ${filed.status}.${filed.edit_allowed === true ? " Changes are open." : ""}` : "Nothing is filed for this number yet." };
    if (filed?.status !== "TWILIO_APPROVED") stop("Twilio has not approved the number, so no text is sent.");
    const phone = (await ask("Your own mobile number, written as +1 and ten digits:\n> ")).trim();
    if (!/^\+1[2-9][0-9]{2}[2-9][0-9]{6}$/.test(phone)) stop("That is not a number written as +1 and ten digits. Nothing was sent.");
    await owner(`Yes, send one text to my phone ending ${last4(phone)}`);
    const sent = await call(`${API}/Accounts/${sid}/Messages.json`, { To: phone, From: number.e164, Body: "Hone: this is one test text from the US number. Reply STOP to opt out." });
    return { ok: Boolean(sent.sid), line: "Twilio accepted one text. See on your phone that it arrived." };
  } catch (err) {
    if (err instanceof Stop) return { ok: false, line: err.message };
    return { ok: false, line: "The step stopped on an answer it could not read. Run 'account' or 'answer' before repeating anything." };
  }
}

const FORM_PAGE = `<!doctype html><meta charset="utf-8"><title>Hone US account check</title><div id="root"></div><script type="module" src="/form.js"></script>`;
const FORM_CODE = `import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { TwilioComplianceEmbed } from "@twilio/twilio-compliance-embed-react";
const session = await (await fetch("/session", { method: "POST" })).json();
createRoot(document.getElementById("root")).render(createElement(TwilioComplianceEmbed, { ...session, frameHeight: 700, onSubmit: () => fetch("/sent", { method: "POST" }) }));`;

// Security: this computer only, one session, and its token is never printed or written to a file.
async function showForm(session, untilClosed) {
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: "silent",
    server: { host: "127.0.0.1" },
    plugins: [
      {
        name: "hone-us-account-check",
        resolveId: (id) => (id === "/form.js" ? "\0form.js" : null),
        load: (id) => (id === "\0form.js" ? FORM_CODE : null),
        configureServer(vite) {
          vite.middlewares.use((req, res, next) => {
            if (req.url === "/") return void res.setHeader("content-type", "text/html").end(FORM_PAGE);
            if (req.method === "POST" && req.url === "/session" && req.headers.origin === `http://${req.headers.host}`) return void res.end(JSON.stringify(session));
            if (req.method === "POST" && req.url === "/sent") {
              console.log("The form says it was sent.");
              return void res.end();
            }
            next();
          });
        },
      },
    ],
  });
  await server.listen();
  await untilClosed(`Open ${server.resolvedUrls.local[0]} and fill in the form. Press Enter here when you are done.\n> `);
  await server.close();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const step = process.argv[2] ?? "";
  if (!step) {
    console.log(Object.entries(STEPS).map(([name, what]) => `${name}: ${what}.`).join("\n"));
  } else if (!process.stdin.isTTY) {
    console.error("Run this yourself in a terminal. No request was made.");
    process.exitCode = 1;
  } else {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    const ask = (question) => terminal.question(question);
    const out = await runStep(step, { env: process.env, fetchImpl: globalThis.fetch, ask, showForm: (session) => showForm(session, ask) });
    terminal.close();
    console.log(out.line);
    process.exitCode = out.ok ? 0 : 1;
  }
}
