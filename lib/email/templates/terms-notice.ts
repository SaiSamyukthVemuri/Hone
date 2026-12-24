import { markdownLiteToHtml } from "@/lib/email/markdown-lite";
import { PREVIOUS_POLICY_DATE, PREVIOUS_POLICY_PATHS } from "@/lib/legal/policy-dates";
import { CANONICAL_HOST } from "@/lib/marketing/content";
import { EMAIL } from "./frame";

export const TERMS_NOTICE_SUBJECT = "Updates to Hone’s Terms and Privacy Policy";

// Constraint: the owner of Hone approves these words. Change none of them without that approval.
const words = (firstName: string | null, appliesFrom: string) => `${firstName ? `Hi ${firstName},` : "Hi,"}

We’re updating Hone’s Terms of Service and Privacy Policy. The new versions apply to you and your studio from **${appliesFrom}**. Until then, the versions dated ${PREVIOUS_POLICY_DATE} apply.

**What stays the same**

- Your studio keeps its arrangement with us, including any fees we already agreed.
- You do not have to take card payments through Hone or buy a subscription to keep using Hone under your present arrangement.
- We will not move your studio to a paid subscription or charge you for one unless you expressly agree.

**What this email is not.** It is not notice that complimentary access is ending. It is not notice that the 0.5% transaction fee is starting. If either ever applies to your studio, we will write to you separately.

**What changes in the Terms**

- Paid monthly plans, for studios that choose one: prices, automatic renewal, offers, plan changes, cancelling and failed payments.
- Complimentary access. If your studio has no written agreement and no agreed fees, the Terms now call this complimentary access. We can end it only by writing to you at least 90 days before. After that, new bookings and new charts stop. You can still complete and chart visits that were booked before, and view, edit and export your records.
- A transaction fee of 0.5% on eligible card payments that a studio takes from clients through Hone. It starts for your studio only after you accept it in Hone and we switch it on. If you already take card payments through Hone, we also email you separately at least 30 days before. If we have agreed in writing that this fee is waived or different for your studio, that agreement applies.
- Closing a studio’s account. Only the studio’s owner, or someone with proper authority, can ask for it. There is now one rule for getting a copy of your data.

**What changes in the Privacy Policy**

- It lists the billing details we keep for studios with a monthly plan, and what Stripe collects and receives. Hone does not store full card numbers.
- It explains how we measure the use of Hone and find errors. It names services that we already use and had not listed: PostHog, Sentry and Upstash. It also says what Google receives if you sign in with Google or connect a calendar. The data processing agreement in the Terms lists them too.
- It describes more exactly how people sign in, and when our staff may open client records. It explains how archived records are kept and how we handle requests for permanent deletion.

**If you keep using Hone from ${appliesFrom},** the new Terms and Privacy Policy apply to you. That is not an agreement to a paid plan or to the 0.5% fee. Each of those needs your own separate yes.

**If you do not agree,** reply to this email before ${appliesFrom}. You can export your data in Settings at any time, and you can ask us to close your studio’s account.

You don’t need to do anything else.

Read the new versions: ${CANONICAL_HOST}/terms and ${CANONICAL_HOST}/privacy

Read the versions of ${PREVIOUS_POLICY_DATE}: ${CANONICAL_HOST}${PREVIOUS_POLICY_PATHS.terms} and ${CANONICAL_HOST}${PREVIOUS_POLICY_PATHS.privacy}

Questions? Reply to this email.

The Hone team`;

export function buildTermsNoticeEmail({ firstName, appliesFrom }: { firstName: string | null; appliesFrom: string }): { subject: string; html: string; text: string } {
  const source = words(firstName, appliesFrom);
  const body = markdownLiteToHtml(source.replace(/https:\/\/\S+/g, (url) => `[${url}](${url})`));
  return {
    subject: TERMS_NOTICE_SUBJECT,
    text: source.replaceAll("**", ""),
    html: `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${TERMS_NOTICE_SUBJECT}</title></head>
  <body style="margin:0; padding:24px 20px; background-color:#FFFFFF;"><div style="max-width:560px; ${EMAIL.body}">${body}</div></body>
</html>`,
  };
}
