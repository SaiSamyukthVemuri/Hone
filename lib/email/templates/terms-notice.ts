import { EARLIER_PRIVACY_PATH, POLICY_CORRECTED_ON, PREVIOUS_POLICY, PREVIOUS_POLICY_PATHS } from "@/lib/legal/policy-dates";
import { CANONICAL_HOST } from "@/lib/marketing/content";
import { letter } from "./frame";

export const TERMS_NOTICE_SUBJECT = "Updates to Hone’s Terms and Privacy Policy";

// Constraint: DRAFT words of December 25, 2026. Sending stays off until the owner of Hone approves them.
const PRIVACY = `**What changes in the Privacy Policy**

- It lists the billing details we keep for studios with a monthly plan, and what Stripe collects and receives. Hone does not store full card numbers.
- It says what we keep of a sign-up or a purchase that was not finished, and for how long.
- We now have a support tool. It shows our staff a studio’s schedule, services, settings and which messages were sent only when the studio’s owner allows it, and only for the time the owner allowed. It cannot open client or clinical records.
- It says what we keep when a person agrees to texts, and when a person replies STOP.
- You can sign in with a code as well as with a link.
- It says that closing an account, giving a copy of its data and deleting data are done by hand after a request.

We already corrected facts in the policy on ${POLICY_CORRECTED_ON}. Since then it names services that were missing before, such as PostHog, Sentry and Upstash, and analytics stays off until you accept it.`;

// Constraint: /privacy and /sms-terms show the later texting versions, which this letter does not describe.
const links = `Read the versions this email is about: ${CANONICAL_HOST}/terms and ${CANONICAL_HOST}${EARLIER_PRIVACY_PATH}

Read the versions of ${PREVIOUS_POLICY}: ${CANONICAL_HOST}${PREVIOUS_POLICY_PATHS.terms} and ${CANONICAL_HOST}${PREVIOUS_POLICY_PATHS.privacy}

Questions? Reply to this email.

The Hone team`;

const hello = (firstName: string | null) => (firstName ? `Hi ${firstName},` : "Hi,");

const ownerWords = (firstName: string | null, appliesFrom: string) => `${hello(firstName)}

We’re updating Hone’s Terms of Service and Privacy Policy. The new versions apply to you and your studio from **${appliesFrom}**. Until then, the versions of ${PREVIOUS_POLICY}, apply.

**What stays the same**

- Your studio keeps its arrangement with us, including any fees we already agreed.
- You do not have to take card payments through Hone or buy a subscription to keep using Hone under your present arrangement.
- We will not move your studio to a paid subscription or charge you for one unless you expressly agree.

**What this email is not.** It is not notice that complimentary access is ending. It is not notice that the 0.5% platform fee is starting. If either ever applies to your studio, we will write to you separately.

**What changes in the Terms**

- Paid monthly plans, for studios that choose one: prices, automatic renewal, offers, plan changes, cancelling and failed payments.
- Complimentary access. If your studio has no written agreement and no agreed fees, the Terms now call this complimentary access. We can end it only by writing to you at least 90 days before. After that, new bookings and new charts stop. You can still complete and chart visits that were booked before, and view, edit and export your records.
- A platform fee of 0.5% on eligible card payments that a studio takes from clients through Hone. It never starts before the studio’s owner accepts it in Hone. If you already take card payments through Hone, we also email you separately at least 30 days before, and we have to switch it on. If we have agreed in writing that this fee is waived or different for your studio, that agreement applies.
- Appointment texts. They are offered where they are available for a studio. Some studios in Canada text from a number that Hone operates and several studios may share. Where a studio gets a toll-free number of its own, Twilio and the phone carriers must approve it first. If your texts were set up earlier, your studio keeps its number.
- Texting rules. The studio is the sender of its texts. It texts only clients who agreed, never for marketing, and follows the SMS Terms: ${CANONICAL_HOST}${PREVIOUS_POLICY_PATHS.smsTerms}
- Health information in the United States. We do not sign HIPAA business associate agreements. A studio must not use Hone for protected health information where HIPAA requires one with us.
- Confidentiality. Section 7.2 no longer says that our personnel are bound by confidentiality obligations. It now says that we treat Client Data as confidential and give access only to people who need it to operate, secure or support Hone.
- Limit of liability. The most that you or we can owe each other is now the greater of US$1,000 and the Hone fees paid in the last 12 months, with a few exceptions. Before, the lower limit was CA$100, and it protected only Hone. The exclusion of indirect damages now protects you too.
- Claims by third parties. The Terms now say exactly which claims against Hone you cover. They limit the amount except in the listed cases, leave out what we caused, and say how a claim is handled.
- Ending the agreement. For a serious breach, either side first gets 14 days to put it right. If we end the agreement without a breach by you, or you end it because we did not repair a serious breach of ours, we pay back the unused part of a paid period. If we stop Hone altogether, we still tell you at least 90 days before.
- Laser and IPL hair removal are now named. The Terms say what the studio is responsible for.
- Closing a studio’s account. Only the studio’s owner, or someone with proper authority, can ask for it. There is now one rule for getting a copy of your data.

${PRIVACY}

**If you keep using Hone from ${appliesFrom},** the new Terms and Privacy Policy apply to you. That is not an agreement to a paid plan or to the 0.5% fee. Each of those needs your own separate yes.

**If you do not agree,** reply to this email before ${appliesFrom}. You can export your data in Settings at any time, and you can ask us to close your studio’s account.

You don’t need to do anything else.

${links}`;

const teamWords = (firstName: string | null, appliesFrom: string) => `${hello(firstName)}

We’re updating Hone’s Terms of Service and Privacy Policy. You get this email because you have a Hone account at a studio. The new versions apply to you from **${appliesFrom}**. Until then, the versions of ${PREVIOUS_POLICY}, apply.

**What stays the same**

- You use Hone as before.
- You do not pay Hone. Only the studio’s owner can agree to a paid plan or a fee.

**What changes in the Terms**

- Most changes are between Hone and the studio’s owner: monthly plans, complimentary access, a 0.5% platform fee on card payments, how a studio turns on appointment texts, and closing a studio’s account.

${PRIVACY}

**If you keep using Hone from ${appliesFrom},** the new Terms and Privacy Policy apply to you.

**If you do not agree,** reply to this email before ${appliesFrom}.

You don’t need to do anything else.

${links}`;

export function buildTermsNoticeEmail({ firstName, appliesFrom, isOwner }: { firstName: string | null; appliesFrom: string; isOwner: boolean }): { subject: string; html: string; text: string } {
  return letter(TERMS_NOTICE_SUBJECT, (isOwner ? ownerWords : teamWords)(firstName, appliesFrom));
}
