import { OLDER_ACCOUNT_STOP_WORDS, SMS_HELP_KEYWORDS } from "./keywords";
import type { TwilioAccount } from "./twilio-account";
import { isFreeTextOptOut, isHelpKeyword, isOptOutKeyword, isStartKeyword } from "./twilio";

export type InboundWord = "help" | "start" | "stop" | "plain_stop" | null;

export function inboundWord(body: string): InboundWord {
  if (isHelpKeyword(body)) return "help";
  if (isStartKeyword(body)) return "start";
  if (isOptOutKeyword(body)) return "stop";
  return isFreeTextOptOut(body) ? "plain_stop" : null;
}

function olderAccountWord(body: string): InboundWord {
  const word = body.trim().toUpperCase();
  if (SMS_HELP_KEYWORDS.includes(word)) return "help";
  if (OLDER_ACCOUNT_STOP_WORDS.includes(word)) return "stop";
  return isStartKeyword(body) ? "start" : null;
}

// Security: the account is the one whose key signed the text, so no read can pick the wrong rule.
// Security: if the number may belong to another account, a wider opt-out still counts, unanswered.
export function wordForAccount(body: string, account: TwilioAccount, numberOwner: "same" | "different" | "unreadable"): InboundWord {
  const wider = inboundWord(body);
  if (account.owner !== "legacy") return wider;
  const older = olderAccountWord(body);
  if (older !== null || numberOwner === "same") return older;
  return wider === "stop" || wider === "plain_stop" ? "stop" : null;
}
