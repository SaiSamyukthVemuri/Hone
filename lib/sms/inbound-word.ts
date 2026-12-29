import { SMS_HELP_KEYWORDS } from "./keywords";
import type { TwilioAccount } from "./twilio-account";
import { isFreeTextOptOut, isHelpKeyword, isOptOutKeyword, isStartKeyword } from "./twilio";

export type InboundWord = "help" | "start" | "stop" | "plain_stop" | null;

export function inboundWord(body: string): InboundWord {
  if (isHelpKeyword(body)) return "help";
  if (isStartKeyword(body)) return "start";
  if (isOptOutKeyword(body)) return "stop";
  return isFreeTextOptOut(body) ? "plain_stop" : null;
}

export function wordForAccount(body: string, account: TwilioAccount): InboundWord {
  const word = inboundWord(body);
  if (account.owner !== "legacy") return word;
  if (word === "plain_stop") return "stop";
  if (word === "help" && !SMS_HELP_KEYWORDS.includes(body.trim().toUpperCase())) return null;
  return word;
}
