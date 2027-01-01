#!/usr/bin/env node
// Security: read-only (GET) check that the From is on the Messaging Service; prints the last 4 only.

const SHARED_CA_FROM = /^\+1[0-9]{10}$/;
const ACCOUNT_SID = /^AC[0-9a-fA-F]{32}$/;
const SERVICE_SID = /^MG[0-9a-fA-F]{32}$/;
const TWILIO_ORIGIN = "https://messaging.twilio.com/";
const MAX_PAGES = 100;

// Security: the only request path; anything but GET is refused before fetch is called.
export function getOnly(fetchImpl) {
  return async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method !== "GET") throw new Error(`sms-sender-preflight is GET only (refused ${method})`);
    if (!String(url).startsWith(TWILIO_ORIGIN)) throw new Error("sms-sender-preflight reads messaging.twilio.com only");
    return fetchImpl(url, { ...init, method: "GET" });
  };
}

const last4 = (value) => String(value ?? "").replace(/[^0-9]/g, "").slice(-4).padStart(4, "?");
const line = (ok, word, text) => ({ ok, line: `${word} sms-sender-preflight: ${text}` });

export async function runSenderPreflight(env, fetchImpl) {
  const service = env.TWILIO_MESSAGING_SERVICE_SID?.trim();
  if (!service) return line(true, "SKIP", "no Messaging Service is configured.");
  const from = env.TWILIO_FROM_NUMBER;
  const tail = last4(from);
  if (typeof from !== "string" || !SHARED_CA_FROM.test(from)) return line(false, "FAIL", `the From ending ${tail} is not a literal +1 E.164 number.`);
  const sid = env.TWILIO_ACCOUNT_SID;
  const token = env.TWILIO_AUTH_TOKEN;
  if (!sid || !ACCOUNT_SID.test(sid) || !token || !SERVICE_SID.test(service)) {
    return line(false, "FAIL", `the From ending ${tail} could not be checked (the Twilio account or Messaging Service setting is missing or malformed).`);
  }
  const unreadable = line(false, "FAIL", `the From ending ${tail} could not be checked (the Messaging Service's numbers were unreadable).`);
  const get = getOnly(fetchImpl);
  const headers = { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString("base64")}`, Accept: "application/json" };
  let url = `${TWILIO_ORIGIN}v1/Services/${service}/PhoneNumbers?PageSize=50`;
  try {
    for (let page = 0; url && page < MAX_PAGES; page += 1) {
      const res = await get(url, { headers });
      if (!res.ok) return unreadable;
      const body = await res.json();
      if (!body || !Array.isArray(body.phone_numbers)) return unreadable;
      if (body.phone_numbers.some((n) => n && n.phone_number === from)) {
        return line(true, "PASS", `the From ending ${tail} is one of the Messaging Service's numbers.`);
      }
      const next = body.meta?.next_page_url ?? null;
      if (next !== null && (typeof next !== "string" || !next.startsWith(TWILIO_ORIGIN))) return unreadable;
      url = next;
    }
    if (url) return unreadable;
  } catch {
    return unreadable;
  }
  return line(false, "FAIL", `the From ending ${tail} is not one of the Messaging Service's numbers.`);
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  const out = await runSenderPreflight(process.env, globalThis.fetch);
  console.log(out.line);
  process.exitCode = out.ok ? 0 : 1;
}
