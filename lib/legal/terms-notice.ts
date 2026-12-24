import { createHash } from "node:crypto";
import { buildTermsNoticeEmail } from "@/lib/email/templates/terms-notice";
import { messageLabel, type MessageState } from "@/lib/commercial/agreement";
import { POLICY_PUBLISHED_ON, policyDates } from "./policy-dates";

export type OwnerFact = {
  user_id: string; email: string | null; active: boolean; confirmed: boolean; blocked: boolean; first_name: string | null; display_name: string | null;
  accepted_on: string | null; left_out: boolean | null;
};
export type StudioFact = { id: string; name: string; arrangement: string | null; invited: boolean; owners: OwnerFact[] };
export type EarlierNotice = { id: string; version: string; userId: string; recipient: string; state: MessageState; errorCode: string | null; providerId: string | null };
export type RecipientRules = { live: boolean; staff: readonly string[]; allowed: (email: string) => boolean };

export type TermsNoticeRecipient = {
  userId: string; userIds: string[]; studioId: string; email: string; sameMailbox: string[]; firstName: string | null; studios: string[];
  acceptedOn: string | null; acceptedLate: boolean; looksLikeTest: boolean; leftOut: boolean; leftOutAs: string[]; earlier: EarlierNotice | null; otherDay: EarlierNotice | null;
};
export type TermsNoticeExcluded = { studio: string; email: string | null; reason: string };
export type TermsNoticePlan = {
  version: string; appliesFrom: string; recipients: TermsNoticeRecipient[]; excluded: TermsNoticeExcluded[]; fingerprint: string;
};

export const EXCLUDED = {
  invited: "Not joined: the owner has an open invitation and sees the new version when they join.",
  closed: "Closed: the studio has no active owner.",
  left: "Left: this person is no longer an active owner of the studio.",
  internal: "Internal: its agreement with Hone says internal.",
  staff: "Hone's own: the address is on Hone's admin list or at hone.care.",
  blocked: "Closed: this login is blocked or deleted.",
  test: "Test: this is a test address that no person reads.",
  unconfirmed: "The owner never confirmed this sign-in address.",
  site: "This is not the live site, which may only email approved test addresses.",
} as const;

const TEST_DOMAIN = /(^|\.)(resend\.dev|example\.(com|org|net)|test|example|invalid|localhost|local)$/;
const TEST_NAME = /\b(demo|test|tests|testing|sandbox|sample|internal)\b/i;
const PLUS = /^([^+@]+)\+[^@]*@/;
const TITLE = /^(dr|mr|mrs|ms|mx|miss|prof)\.?$/i;

function whyNot(studio: StudioFact, owner: OwnerFact, rules: RecipientRules): string | null {
  const email = addressOf(owner);
  const domain = email.slice(email.lastIndexOf("@") + 1);
  if (!owner.active) return EXCLUDED.left;
  if (studio.arrangement === "internal") return EXCLUDED.internal;
  if (rules.staff.some((address) => mailboxOf(address) === mailboxOf(email)) || domain === "hone.care") return EXCLUDED.staff;
  if (owner.blocked) return EXCLUDED.blocked;
  if (rules.live && TEST_DOMAIN.test(domain)) return EXCLUDED.test;
  if (!owner.confirmed || email === "") return EXCLUDED.unconfirmed;
  return rules.allowed(email) ? null : EXCLUDED.site;
}

const addressOf = (owner: OwnerFact) => (owner.email ?? "").trim().toLowerCase();
export const mailboxOf = (email: string) => email.trim().toLowerCase().replace(PLUS, "$1@");

// Security: the name goes into an email, so only a plain name is used. Anything else gives "Hi,".
function firstNameOf({ first_name, display_name }: OwnerFact): string | null {
  const name = first_name?.trim() || display_name?.trim().split(/\s+/)[0] || "";
  return /^[\p{L}\p{M}'’. -]{1,80}$/u.test(name) && !TITLE.test(name) ? name : null;
}

type Login = { studio: StudioFact; owner: OwnerFact; email: string };

const REPLACED = "replaced";
const MAY_HAVE_ARRIVED: ReadonlySet<MessageState> = new Set(["sending", "sent", "delivered", "uncertain"]);

// Constraint: a choice counts for every login of the mailbox, as in the database, also for a closed one.
function personOf(logins: Login[], sameBox: OwnerFact[], notices: EarlierNotice[], publishedOn: string): TermsNoticeRecipient {
  const isLate = ({ owner }: Login) => owner.accepted_on === null || owner.accepted_on >= publishedOn;
  const included = logins.filter((login) => !isLate(login) || login.owner.left_out === false);
  const candidates = included.length > 0 ? included : logins;
  const userIds = [...new Set(sameBox.map((owner) => owner.user_id))].sort();
  const mine = notices.filter((n) => n.errorCode !== REPLACED).filter((n) => userIds.includes(n.userId) || mailboxOf(n.recipient) === mailboxOf(logins[0].email));
  const today = mine.filter((n) => n.version === publishedOn);
  const earlier = today.find((n) => n.state !== "pending") ?? today[0] ?? null;
  const others = mine.filter((n) => n.version !== publishedOn).sort((a, b) => (a.version < b.version ? 1 : -1));
  const addresses = [...new Set(logins.map((login) => login.email))].sort();
  const possible = addresses.filter((address) => candidates.some((login) => login.email === address));
  const email = possible.find((address) => address === earlier?.recipient.trim().toLowerCase()) ?? possible[0];
  const { studio, owner } = candidates.find((login) => login.email === email)!;
  const acceptedLate = logins.every(isLate);
  const looksLikeTest = logins.every((login) => TEST_NAME.test(login.studio.name));
  const leftOutLogins = sameBox.filter((login) => login.left_out === true);
  const guess = acceptedLate ? included.length === 0 : looksLikeTest && !sameBox.some((login) => login.left_out === false);
  return {
    userId: owner.user_id, userIds, studioId: studio.id, email, sameMailbox: addresses.filter((address) => address !== email), firstName: firstNameOf(owner),
    studios: [...new Set(logins.map((login) => login.studio.name))], looksLikeTest,
    acceptedOn: owner.accepted_on, acceptedLate, leftOut: leftOutLogins.length > 0 || guess,
    leftOutAs: [...new Set(leftOutLogins.map(addressOf))].filter((address) => !addresses.includes(address)).sort(),
    earlier, otherDay: others.find((n) => MAY_HAVE_ARRIVED.has(n.state)) ?? others[0] ?? null,
  };
}

export function planTermsNotice(studios: StudioFact[], notices: EarlierNotice[], rules: RecipientRules, publishedOn: string = POLICY_PUBLISHED_ON): TermsNoticePlan {
  const { existingAccountsFrom: appliesFrom } = policyDates(publishedOn);
  const people = new Map<string, Login[]>();
  const mailboxes = new Map<string, OwnerFact[]>();
  for (const owner of studios.flatMap((studio) => studio.owners)) {
    const mailbox = mailboxOf(addressOf(owner));
    mailboxes.set(mailbox, [...(mailboxes.get(mailbox) ?? []), owner]);
  }
  const excluded: TermsNoticeExcluded[] = [];
  for (const studio of studios) {
    if (!studio.owners.some((owner) => owner.active)) {
      excluded.push({ studio: studio.name, email: null, reason: studio.invited ? EXCLUDED.invited : EXCLUDED.closed });
      continue;
    }
    for (const owner of studio.owners) {
      const reason = whyNot(studio, owner, rules);
      const email = addressOf(owner);
      if (reason) excluded.push({ studio: studio.name, email: email || null, reason });
      else people.set(mailboxOf(email), [...(people.get(mailboxOf(email)) ?? []), { studio, owner, email }]);
    }
  }
  const recipients = [...people].map(([mailbox, logins]) => personOf(logins, mailboxes.get(mailbox) ?? [], notices, publishedOn)).sort((a, b) => a.email.localeCompare(b.email));
  const shown = recipients.map((r) => [r, buildTermsNoticeEmail({ firstName: r.firstName, appliesFrom })]);
  const fingerprint = createHash("sha256").update(JSON.stringify([publishedOn, appliesFrom, shown])).digest("hex");
  return { version: publishedOn, appliesFrom, recipients, excluded, fingerprint };
}

export const canStillGet = ({ earlier }: Pick<TermsNoticeRecipient, "earlier">) => earlier === null || earlier.state === "pending";
export const isAgain = ({ otherDay }: Pick<TermsNoticeRecipient, "otherDay">) => otherDay !== null && MAY_HAVE_ARRIVED.has(otherDay.state);

export const stillToSend = (plan: Pick<TermsNoticePlan, "recipients">, again: boolean) =>
  plan.recipients.filter((r) => canStillGet(r) && !r.leftOut && (again || !isAgain(r)));

export function noticeLabel(notice: Pick<EarlierNotice, "state" | "errorCode">): ReturnType<typeof messageLabel> {
  if (notice.state === "pending") return { label: "Not sent yet", tone: "warning", detail: "It was not accepted for sending. Send again to try once more." };
  if (notice.state === "failed") return { label: "Refused", tone: "danger", detail: "The email provider refused it for good. Hone does not try again. Write to this owner by hand." };
  if (notice.state === "uncertain") return { label: "Unknown", tone: "warning", detail: "The email provider gave no clear answer, so it may have arrived. Hone never sends it again." };
  return messageLabel(notice);
}

export type TermsNoticeStop = "off" | "preview" | "not_live" | "no_mail" | "no_day" | "too_early" | "too_late";
export const STOP: Record<TermsNoticeStop, string> = {
  off: "Sending is switched off on this site. Only a dry run is possible.",
  preview: "This is a preview of Hone. It never sends this email.",
  not_live: "This copy of Hone uses the live address but is not the live site. It never sends this email.",
  no_mail: "Email is not set up on this site.",
  no_day: "The publish day is not set, so there is no version to write about.",
  too_early: "The publish day is still to come. Send on that day, after the new pages are live.",
  too_late: "It is too late for this publish day: owners would get less than the 30 days the Terms promise. Publish with a new day first.",
};

type Env = Readonly<Record<string, string | undefined>>;

// Security: with the live address, only the live deployment may send or save anything.
export function wrongPlace(env: Env, live: boolean): "preview" | "not_live" | null {
  if (env.VERCEL_ENV === "preview") return "preview";
  return live && env.VERCEL_ENV !== "production" ? "not_live" : null;
}

// Constraint: 30 days are promised and publishing gives 31, so only that day and the next will do.
export function termsNoticeStop(input: { env: Env; live: boolean; hasMail: boolean; today: string; publishedOn?: string }): TermsNoticeStop | null {
  const publishedOn = input.publishedOn ?? POLICY_PUBLISHED_ON;
  if (input.env.HONE_TERMS_NOTICE_ENABLED !== "true") return "off";
  const place = wrongPlace(input.env, input.live);
  if (place) return place;
  if (!input.hasMail) return "no_mail";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(publishedOn) ? Date.parse(publishedOn + "T00:00:00Z") : NaN;
  if (Number.isNaN(day)) return "no_day";
  const passed = (Date.parse(input.today + "T00:00:00Z") - day) / 86_400_000;
  return passed < 0 ? "too_early" : passed > 1 ? "too_late" : null;
}
