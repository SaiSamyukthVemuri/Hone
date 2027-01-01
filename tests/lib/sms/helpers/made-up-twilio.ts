import { vi } from "vitest";
import { CA_SUB_SID, CA_SUB_TOKEN, LEGACY_SID, LEGACY_TOKEN, PARENT_SID, PARENT_TOKEN, US_SUB_SID, US_SUB_TOKEN } from "../../../fixtures/twilio-accounts";

export type AccountName = "legacy" | "parent" | "us" | "ca";
const ACCOUNTS: Record<AccountName, { sid: string; token: string }> = {
  legacy: { sid: LEGACY_SID, token: LEGACY_TOKEN },
  parent: { sid: PARENT_SID, token: PARENT_TOKEN },
  us: { sid: US_SUB_SID, token: US_SUB_TOKEN },
  ca: { sid: CA_SUB_SID, token: CA_SUB_TOKEN },
};
// "suspended" is Twilio's answer for an account that is not active: https://www.twilio.com/docs/api/errors/20005
// "slow" never answers: the caller's own limit ends it.
export type Outage = "error" | "timeout" | "suspended" | "slow";
export type InboxText = { account: AccountName; sid: string; from: string; to: string; body: string; at: string; direction?: string };
export type SentText = { account: AccountName; from: string | null; to: string | null; service: string | null; body: string | null };

// A made-up Twilio with the older account, Hone's parent account and two studios' subaccounts: it takes a call only with that account's own
// token, and a text only from that account's own number. The parent may also read a subaccount, which is where its token comes from.
export function madeUpTwilio(numbers: Partial<Record<AccountName, readonly string[]>>) {
  const tokens: Record<AccountName, string> = { legacy: LEGACY_TOKEN, parent: PARENT_TOKEN, us: US_SUB_TOKEN, ca: CA_SUB_TOKEN };
  const sent: SentText[] = [];
  const refused: string[] = [];
  const calls: string[] = [];
  const inbox: InboxText[] = [];
  const pageSize = 2;
  let down: { account: AccountName; how: Outage } | null = null;
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status }));
  const names = Object.keys(ACCOUNTS) as AccountName[];
  const fetch = vi.fn((url: string | URL, init?: { headers?: HeadersInit; body?: unknown; signal?: AbortSignal }) => {
    const [, sid, wholeAccount] = /\/Accounts\/(AC[0-9a-f]{32})(\.json)?/.exec(String(url)) ?? [];
    const basic = new Headers(init?.headers).get("authorization") ?? "";
    const [user, token] = Buffer.from(basic.replace(/^Basic /, ""), "base64").toString().split(":");
    const account = names.find((name) => ACCOUNTS[name].sid === user && tokens[name] === token);
    calls.push(account ?? "unknown");
    if (!account || (sid !== undefined && sid !== user && !(account === "parent" && wholeAccount))) {
      refused.push("credentials");
      return json(401, { code: 20003 });
    }
    if (down?.account === account && down.how === "slow") {
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    }
    if (down?.account === account && down.how === "suspended") return json(403, { code: 20005 });
    if (down?.account === account) return down.how === "timeout" ? Promise.reject(Object.assign(new Error("aborted"), { name: "AbortError" })) : json(503, { code: 20500 });
    if (wholeAccount) {
      const asked = names.find((name) => ACCOUNTS[name].sid === sid);
      return asked === "us" || asked === "ca" ? json(200, { sid, owner_account_sid: PARENT_SID, status: "active", auth_token: tokens[asked] }) : json(404, { code: 20404 });
    }
    if (init?.body === undefined && String(url).includes("/Messages.json")) {
      const { searchParams } = new URL(String(url));
      const asSender = searchParams.get("From");
      if (asSender !== null) {
        const own = inbox.filter((t) => t.account === account && t.from === asSender);
        return json(200, { messages: own.map((t) => ({ sid: t.sid, from: t.from, to: t.to, body: t.body, direction: t.direction ?? "inbound" })), next_page_uri: null });
      }
      const page = Number(searchParams.get("Page") ?? 0);
      const all = inbox.filter((t) => t.account === account && t.to === searchParams.get("To") && t.at.slice(0, 10) >= (searchParams.get("DateSent>") ?? "9"));
      const messages = all.slice(page * pageSize, (page + 1) * pageSize).map((t) => ({ sid: t.sid, from: t.from, to: t.to, body: t.body, direction: t.direction ?? "inbound", date_sent: new Date(t.at).toUTCString() }));
      searchParams.set("Page", String(page + 1));
      return json(200, { messages, next_page_uri: all.length > (page + 1) * pageSize ? `/2010-04-01/Accounts/${sid}/Messages.json?${searchParams}` : null });
    }
    const form = new URLSearchParams(String(init?.body ?? ""));
    const from = form.get("From");
    if (from !== null && !(numbers[account] ?? []).includes(from)) {
      refused.push("number");
      return json(400, { code: 21606 });
    }
    sent.push({ account, from, to: form.get("To"), service: form.get("MessagingServiceSid"), body: form.get("Body") });
    return json(201, { sid: `SM${"ab".repeat(16)}` });
  });
  return {
    fetch, sent, refused, calls, tokens, inbox,
    goDown: (account: AccountName, how: Outage) => void (down = { account, how }),
    comeBack: () => void (down = null),
  };
}
