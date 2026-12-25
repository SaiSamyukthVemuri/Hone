import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { SMS_DISPLAY_NAME_MAX } from "./sms-identity";
import { resolveStudioSmsName } from "./studio-display-name";
import type { TwilioAccount } from "./twilio-account";

const NOT_IN_A_NAME = /[^\p{L}\p{M}\p{N} &'’.,+!|()-]+/gu;
const LINK_START = /\b(?:https?|www)\b[\s.:/]*/giu;
const DOT_INSIDE_A_WORD = /[.。｡]+(?=[\p{L}\p{N}])/gu;
// Security: applied last, across everything a name may keep between two digits.
const PHONE = /\+?\(?\p{Nd}(?:[^\p{L}\p{N}]*\p{Nd}){6,}/gu;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

// Security: nobody checks a studio's name before a text, so it carries no link, phone or hidden character.
export function safeNameInText(name: string): string | null {
  const plain = name
    .normalize("NFKC")
    .replace(LINK_START, " ")
    .replace(DOT_INSIDE_A_WORD, ". ")
    .replace(NOT_IN_A_NAME, " ")
    .replace(PHONE, " ")
    .replace(/ {2,}/g, " ")
    .trim();
  const short = [...plain].slice(0, SMS_DISPLAY_NAME_MAX).join("").trim();
  return LETTER_OR_DIGIT.test(short) ? short : null;
}

// Constraint: the studio on Hone's list keeps its name exactly as before; null means no text goes.
export async function nameInText(admin: SupabaseClient, account: TwilioAccount, studio: { id: string; name?: string | null }): Promise<string | null> {
  const name = await resolveStudioSmsName(admin, studio);
  return account.owner === "legacy" && !account.countedStudio ? name : safeNameInText(name);
}
