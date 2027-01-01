import { SMS_HELP_KEYWORDS } from "./keywords";
import { isFreeTextOptOut } from "./plain-stop";
import type { TwilioAccount } from "./twilio-account";
import { isFrenchHelpKeyword, isHelpKeyword, isOptOutKeyword, isStartKeyword } from "./twilio";

export type InboundWord = "help" | "start" | "stop" | "plain_stop" | null;

export function inboundWord(body: string): InboundWord {
  if (isHelpKeyword(body)) return "help";
  if (isStartKeyword(body)) return "start";
  if (isOptOutKeyword(body)) return "stop";
  return isFreeTextOptOut(body) ? "plain_stop" : null;
}

export function wordForAccount(body: string, account: TwilioAccount, optOutType?: string): InboundWord {
  const provider = optOutType?.trim().toUpperCase();
  if (provider === "STOP") return "stop";
  const word = inboundWord(body);
  if (optOutType !== undefined) {
    if (word === "stop" || word === "plain_stop") return "stop";
    return provider === "START" && word === "start" ? "start" : null;
  }
  if (account.owner !== "legacy") return word;
  if (word === "plain_stop") return "stop";
  if (word === "help" && !isFrenchHelpKeyword(body) && !SMS_HELP_KEYWORDS.includes(body.trim().toUpperCase())) return null;
  return word;
}
