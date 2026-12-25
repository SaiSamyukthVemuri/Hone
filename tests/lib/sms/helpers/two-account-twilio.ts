import { vi } from "vitest";
import { CA_ACCOUNT_SID, CA_AUTH_TOKEN, US_ACCOUNT_SID, US_AUTH_TOKEN } from "../../../fixtures/us-twilio-account";

export type AccountName = "ca" | "us";
const TOKENS: Record<AccountName, { sid: string; token: string }> = {
  ca: { sid: CA_ACCOUNT_SID, token: CA_AUTH_TOKEN },
  us: { sid: US_ACCOUNT_SID, token: US_AUTH_TOKEN },
};
// "suspended" is Twilio's answer for an account that is not active: https://www.twilio.com/docs/api/errors/20005
export type Outage = "error" | "timeout" | "suspended";
export type SentText = { account: AccountName; from: string | null; to: string | null; service: string | null; body: string | null };

// A made-up Twilio with two accounts: it takes a call only with that account's own token, and a text only from that account's own number.
export function twoAccountTwilio(numbers: Record<AccountName, readonly string[]>) {
  const sent: SentText[] = [];
  const refused: string[] = [];
  const calls: string[] = [];
  let down: { account: AccountName; how: Outage } | null = null;
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const fetch = vi.fn((url: string | URL, init?: { headers?: HeadersInit; body?: unknown }) => {
    const sid = /\/Accounts\/(AC[0-9a-f]{32})\//.exec(String(url))?.[1];
    const basic = new Headers(init?.headers).get("authorization") ?? "";
    const [user, token] = Buffer.from(basic.replace(/^Basic /, ""), "base64").toString().split(":");
    const account = (Object.keys(TOKENS) as AccountName[]).find((name) => TOKENS[name].sid === user && TOKENS[name].token === token);
    calls.push(account ?? "unknown");
    if (!account || (sid !== undefined && sid !== user)) {
      refused.push("credentials");
      return json(401, { code: 20003 });
    }
    if (down?.account === account && down.how === "suspended") return json(403, { code: 20005 });
    if (down?.account === account) return down.how === "timeout" ? Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })) : json(503, { code: 20500 });
    const form = new URLSearchParams(String(init?.body ?? ""));
    const from = form.get("From");
    if (from !== null && !numbers[account].includes(from)) {
      refused.push("number");
      return json(400, { code: 21606 });
    }
    sent.push({ account, from, to: form.get("To"), service: form.get("MessagingServiceSid"), body: form.get("Body") });
    return json(201, { sid: `SM${"ab".repeat(16)}` });
  });
  return { fetch, sent, refused, calls, goDown: (account: AccountName, how: Outage) => void (down = { account, how }) };
}
