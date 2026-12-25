import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCancellationEmail,
  buildClientConfirmationEmail,
  buildPractitionerNotificationEmail,
} from "@/lib/email/templates/appointment";
import {
  build24hReminderEmail,
  build2hReminderEmail,
  buildNoShowFollowupEmail,
} from "@/lib/email/templates/reminders";
import { buildPostcareEmail } from "@/lib/email/templates/postcare";
import { buildIntakeReminderEmail } from "@/lib/email/templates/intake-reminder";
import { buildIntakeRequestEmail } from "@/lib/email/templates/intake-request";
import { buildPortalMagicLinkEmail } from "@/lib/email/templates/portal-magic-link";
import { buildCardDeclinedEmail } from "@/lib/email/templates/card-declined";
import { buildConsentRequestEmail } from "@/lib/email/templates/consent-request";
import { buildRefundConfirmationEmail } from "@/lib/email/templates/refund-confirmation";
import { buildPortalMessageNotificationEmail } from "@/lib/email/templates/portal-message-notification";
import { buildPortalReplyNotificationEmail } from "@/lib/email/templates/portal-reply-notification";
import { buildInvitationEmail } from "@/lib/email/templates/invitation";
import { buildStatement } from "@/lib/commercial/statement";
import { buildAccessEndingEmail } from "@/lib/email/templates/access-ending";
import { buildStudioAccessEmail } from "@/lib/email/templates/studio-access";
import { buildStudioInvitationEmail } from "@/lib/email/templates/studio-invitation";
import { buildStudioWelcomeEmail } from "@/lib/email/templates/studio-welcome";
import { buildTermsNoticeEmail } from "@/lib/email/templates/terms-notice";
import { buildTextingEmail } from "@/lib/email/templates/texting-setup";
import { buildWaitlistRecipientProofEmail } from "@/lib/email/templates/waitlist-recipient-proof";
import { buildWaitlistInvitationEmail } from "@/lib/email/templates/waitlist-invitation";
import { buildWaitlistInvitationReminderEmail, buildWaitlistWithdrawnEmail } from "@/lib/email/templates/waitlist-client-notices";
import { buildWaitlistDeclineOwnerEmail } from "@/lib/email/templates/waitlist-decline-owner";
import {
  buildNewClientWaitlistClientEmail,
  buildNewClientWaitlistStudioEmail,
} from "@/lib/email/templates/new-client-waitlist";
import { buildAppointmentMovedEmail } from "@/lib/email/notify-appointment-moved";
import { FORBIDDEN, plainTextPreview, previewLeaks, simulatedPreview } from "./helpers/email-preview";
const ROOT = path.resolve(__dirname, "../../..");
const SHORTEST = "Q";
const LONG = "Synthetic Studio of the Northern Riverside Wellness Collective";
const CLIENT = "Zephyrine Synthetic-Client";
const SERVICE = "Synthetic Upper Lip Electrolysis";
const TZ = "America/Toronto";
const START = new Date("2031-03-04T20:45:00Z");
const END = new Date("2031-03-04T21:30:00Z");
const SUBJECT_FORBIDDEN: RegExp[] = [
  /Zephyrine/,
  /Electrolysis|Upper Lip/i,
  /\b\d{1,2}:\d{2}\b/,
  /\b(AM|PM)\b/,
  /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i,
  /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/i,
  /\b(today|tomorrow|tonight)\b/i,
  /\b2031\b/,
];
type Email = { subject: string; html: string; text: string };
type Decision =
  | { kind: "PER_EVENT"; build: (studio: string, ref: string) => Email; event: string }
  // publicDay: a day that is no appointment and that the owner of Hone wants in the first lines. Only that exact text is allowed.
  | { kind: "SUPERSEDES"; build: (studio: string) => Email; why: string; publicDay?: string }
  | { kind: "HELD"; why: string; owner: string };
const ENFORCED_ON_1051 = new Set<string>([]);
const reminderProps = (studio: string, ref: string) => ({
  clientName: CLIENT,
  studioName: studio,
  studioAddress: null,
  practitionerName: "Synthetic Practitioner",
  serviceName: SERVICE,
  durationMinutes: 45,
  startsAt: START,
  endsAt: END,
  timezone: TZ,
  cancellationUrl: "https://hone.care/cancel/tok_SYNTH",
  rescheduleUrl: null,
  preCareInstructions: null,
  treatmentTimeLine: null,
  bookingReference: ref,
});
const cancellation = (isClient: boolean) => (studio: string, ref: string) =>
  buildCancellationEmail({
    recipientName: isClient ? CLIENT : "Synthetic Practitioner",
    clientName: CLIENT,
    studioName: studio,
    serviceName: SERVICE,
    durationMinutes: 45,
    startsAt: START,
    timezone: TZ,
    actorName: isClient ? null : CLIENT,
    actorRole: isClient ? "practitioner" : "client",
    reason: null,
    isClient,
    bookingReference: ref,
  });
const moved = (kind: "moved" | "reassigned" | "moved_and_reassigned") => (studio: string, ref: string) =>
  buildAppointmentMovedEmail({
    kind,
    studioName: studio,
    serviceName: SERVICE,
    startsAt: START,
    timezone: TZ,
    practitionerName: "Synthetic Practitioner",
    manageUrl: "https://hone.care/manage/tok_SYNTH",
    rescheduleUrl: "https://hone.care/reschedule/tok_SYNTH",
    bookingReference: ref,
  });
const DECISIONS: Record<string, Decision[]> = {
  buildClientConfirmationEmail: [{
    kind: "PER_EVENT", event: "each booking",
    build: (s, ref) => buildClientConfirmationEmail({ ...reminderProps(s, ref), studioEmail: "studio@synthetic.invalid", intakeUrl: null }),
  }],
  buildPractitionerNotificationEmail: [{
    kind: "PER_EVENT", event: "each booking (to the practitioner/owner)",
    build: (s, ref) => buildPractitionerNotificationEmail({
      practitionerName: "Synthetic Practitioner", clientName: CLIENT, clientEmail: "client@synthetic.invalid",
      clientPhone: null, studioName: s, serviceName: SERVICE, startsAt: START, endsAt: END, timezone: TZ,
      notes: null, appointmentUrl: "https://hone.care/calendar/x", referralSourceLabel: null, bookingReference: ref,
    }),
  }],
  buildCancellationEmail: [
    { kind: "PER_EVENT", event: "each cancelled booking (client)", build: cancellation(true) },
    { kind: "PER_EVENT", event: "each cancelled booking (owner/practitioner; Codex 4355360172)", build: cancellation(false) },
  ],
  build24hReminderEmail: [{ kind: "PER_EVENT", event: "each booking's 24h reminder (Codex 4355360168)", build: (s, ref) => build24hReminderEmail(reminderProps(s, ref)) }],
  build2hReminderEmail: [{ kind: "PER_EVENT", event: "each booking's 2h reminder", build: (s, ref) => build2hReminderEmail(reminderProps(s, ref)) }],
  buildNoShowFollowupEmail: [{
    kind: "PER_EVENT", event: "each missed booking",
    build: (s, ref) => buildNoShowFollowupEmail({ clientName: CLIENT, studioName: s, rebookUrl: null, bookingReference: ref }),
  }],
  buildPostcareEmail: [{
    kind: "PER_EVENT", event: "each completed visit",
    build: (s, ref) => buildPostcareEmail({
      clientName: CLIENT, studioName: s, studioEmail: null, practitionerName: "Synthetic Practitioner",
      serviceName: SERVICE, startsAt: START, timezone: TZ, aftercareText: "Synthetic aftercare text.",
      warningSignsText: null, productRecommendationsText: null, reviewUrl: null, bookingReference: ref,
    }),
  }],
  buildIntakeReminderEmail: [{
    kind: "PER_EVENT", event: "each booking's standalone intake reminder",
    build: (s, ref) => buildIntakeReminderEmail({ kind: "24h", studioName: s, intakeUrl: "https://hone.care/intake/tok_SYNTH", startsAt: START, timezone: TZ, bookingReference: ref }),
  }],
  buildIntakeRequestEmail: [{
    kind: "PER_EVENT", event: "each reissued intake form (a new intake row per reissue)",
    build: (s, ref) => buildIntakeRequestEmail({ studioName: s, intakeUrl: "https://hone.care/intake/tok_SYNTH", intakeReference: ref }),
  }],
  buildAppointmentMovedEmail: [
    { kind: "PER_EVENT", event: "each moved booking (Codex 4355360162)", build: moved("moved") },
    { kind: "PER_EVENT", event: "each reassigned booking", build: moved("reassigned") },
    { kind: "PER_EVENT", event: "each moved and reassigned booking", build: moved("moved_and_reassigned") },
  ],
  buildPortalMagicLinkEmail: [{
    kind: "SUPERSEDES", why: "Each request mints a fresh sign-in link; only the newest matters, and PR #127 already rewords the subject for exactly this.",
    build: (s) => buildPortalMagicLinkEmail({ studioName: s, magicLink: "https://hone.care/portal/verify/tok_SYNTH" }),
  }],
  buildPortalMessageNotificationEmail: [{
    kind: "SUPERSEDES", why: "Carries no message content: every notice points to the same secure portal inbox, which shows every message whichever notice is opened.",
    build: (s) => buildPortalMessageNotificationEmail({ studioName: s, portalLoginUrl: "https://hone.care/portal/login?studio=synthetic" }),
  }],
  buildPortalReplyNotificationEmail: [{
    kind: "SUPERSEDES", why: "Studio-facing pointer with no content: every notice opens the same client profile message list.",
    build: (s) => buildPortalReplyNotificationEmail({ studioName: s, clientProfileUrl: "https://hone.care/clients/x" }),
  }],
  buildInvitationEmail: [{
    kind: "SUPERSEDES", why: "One per studio membership; a re-invite replaces the previous one, and the studio name already separates different studios. Staff-facing; takes no client data.",
    build: (s) => buildInvitationEmail({ inviteeEmail: "staff@synthetic.invalid", inviteeDisplayName: "Synthetic Practitioner", studioName: s, inviterName: "Synthetic Owner" }),
  }],
  buildAccessEndingEmail: [{
    kind: "SUPERSEDES", why: "One open end per studio; sending again repeats the same day, and another day needs the first one taken back. Staff-facing; takes no client data.",
    build: (s) => buildAccessEndingEmail({ studioId: "11111111-1111-4111-8111-111111111111", studioName: s, lastDay: "2031-03-06", origin: "https://hone.care" }),
  }],
  buildStudioAccessEmail: (["access_suspended", "access_reopened"] as const).map((kind) => ({
    kind: "SUPERSEDES" as const, why: "One per closing and one per way back (0637's unique index); the newest says whether the studio is open. Staff-facing; takes no client data.",
    build: (s: string) => buildStudioAccessEmail({ kind, studioId: "11111111-1111-4111-8111-111111111111", studioName: s, billing: { state: "runs", endsAt: null, owes: false }, origin: "https://hone.care" }),
  })),
  buildStudioInvitationEmail: [{
    kind: "SUPERSEDES", why: "One open offer per studio; a changed offer closes the older one, and every copy opens the same activation page, which shows the newest agreement. The subject is the owner of Hone's own wording. Staff-facing; takes no client data.",
    build: (s) => buildStudioInvitationEmail({ studioId: "11111111-1111-4111-8111-111111111111", studioName: s, ownerFirstName: "Synthetic", statement: buildStatement({ plan: "studio", practitioners: 3, receptionists: 1, arrangement: "complimentary", freeThrough: null }, true), origin: "https://hone.care" }),
  }],
  buildTextingEmail: [{
    kind: "SUPERSEDES", why: "It asks for the owner's next step or gives the newest answer about the one texting number, so a later one replaces an earlier one.",
    build: (s) => buildTextingEmail({ studioName: s, origin: "https://hone.care", message: { kind: "reminder", step: "setup" } }),
  }],
  buildStudioWelcomeEmail: [{
    kind: "SUPERSEDES", why: "One per new studio (0430's durable claim); an operator's resend replaces the previous one, and the studio name already separates different studios. Staff-facing; takes no client data.",
    build: (s) => buildStudioWelcomeEmail({ studioId: "11111111-1111-4111-8111-111111111111", studioName: s, ownerName: "Synthetic Owner", plan: "studio", invited: true, paid: false, origin: "https://hone.care" }),
  }],
  buildTermsNoticeEmail: [{
    kind: "SUPERSEDES", why: "One for each address and version (0607's unique index), and a later version replaces the earlier one. The subject is the owner of Hone's approved wording. Staff-facing; takes no client data.",
    publicDay: "March 4, 2031",
    build: () => buildTermsNoticeEmail({ firstName: "Synthetic", appliesFrom: "March 4, 2031" }),
  }],
  buildWaitlistRecipientProofEmail: [{
    kind: "SUPERSEDES", why: "A new code makes every earlier code stop working, and the body says so (template header, 'KNOWN LIMITATION').",
    build: (s) => buildWaitlistRecipientProofEmail({ studioName: s, code: "K7Q2M9XD", windowMinutes: 15, action: "book" }),
  }],
  buildWaitlistInvitationEmail: [{
    kind: "PER_EVENT", event: "each invitation (an entry can be invited, expire, requeue and be invited again)",
    build: (s, ref) => buildWaitlistInvitationEmail({ studioName: s, invitationUrl: "https://hone.care/invitation/tokSYNTH", expiresAtLabel: "on Thursday, March 6, 2031 at 3:45 PM UTC", invitationReference: ref }),
  }],
  buildWaitlistInvitationReminderEmail: [{
    kind: "PER_EVENT", event: "one reminder per invitation, threaded with that invitation's email by sharing its reference",
    build: (s, ref) => buildWaitlistInvitationReminderEmail({ studioName: s, expiresAtLabel: "on Thursday, March 6, 2031 at 3:45 PM UTC", sentOnLabel: "Monday, March 3", studioContactEmail: "studio@example.test", invitationReference: ref }),
  }],
  buildWaitlistWithdrawnEmail: [{
    kind: "PER_EVENT", event: "each owner withdrawal of an invitation (its reference) or removal from the waitlist (the entry's reference)",
    build: (s, ref) => buildWaitlistWithdrawnEmail({ studioName: s, kind: "invitation_withdrawn", studioContactEmail: "studio@example.test", reference: ref }),
  }, {
    kind: "PER_EVENT", event: "removal from the waitlist",
    build: (s, ref) => buildWaitlistWithdrawnEmail({ studioName: s, kind: "removed_from_waitlist", studioContactEmail: null, reference: ref }),
  }],
  buildNewClientWaitlistClientEmail: [{
    kind: "PER_EVENT", event: "each waitlist join (a removed person may rejoin)",
    build: (s, ref) => buildNewClientWaitlistClientEmail({ studioName: s, name: CLIENT, joinReference: ref }),
  }],
  buildNewClientWaitlistStudioEmail: [{
    kind: "PER_EVENT", event: "each waitlist join (to the owner)",
    build: (s, ref) => buildNewClientWaitlistStudioEmail({ studioName: s, name: CLIENT, email: "zephyrine@synthetic.invalid", phone: null, joinReference: ref }),
  }],
  buildWaitlistDeclineOwnerEmail: [{
    kind: "SUPERSEDES", why: "Sam fixed the subject and body: one generic notice, to studio owners, that names no person and carries no per-event reference. Every copy links to the same follow-up list, which shows every open response, so a later email says nothing an earlier one did not. Studio-facing; takes no client data.",
    build: () => buildWaitlistDeclineOwnerEmail({ appOrigin: "https://hone.care" }),
  }],
  buildCardDeclinedEmail: [{
    kind: "PER_EVENT", event: "each declined late-cancellation or no-show fee charge (the visit's booking reference)",
    build: (s, ref) => buildCardDeclinedEmail({ studioName: s, clientName: CLIENT, chargeLabel: "Late cancellation fee", appointmentDateLabel: "Tuesday, March 4", amountLabel: "$25.00 CAD", cardLabel: "Visa ending in 4242", updateCardUrl: "https://hone.care/portal/login?studio=synthetic", studioContactEmail: "studio@example.test", reference: ref }),
  }],
  buildConsentRequestEmail: [{
    kind: "PER_EVENT", event: "each distinct set of consent form versions a client is asked to sign (a reference derived from the send's dedupe key)",
    build: (s, ref) => buildConsentRequestEmail({ studioName: s, forms: [{ title: "Treatment consent", updated: true }], appointmentDateLabel: "Tuesday, March 4", actionUrl: "https://hone.care/intake/tok_SYNTH", action: "intake", studioContactEmail: "studio@example.test", reference: ref }),
  }],
  buildRefundConfirmationEmail: [{
    kind: "PER_EVENT", event: "each settled refund (the visit's booking reference, or the payment reference)",
    build: (s, ref) => buildRefundConfirmationEmail({ studioName: s, clientName: CLIENT, scope: "partial", refundAmountLabel: "$30.00 CAD", originalAmountLabel: "$90.00 CAD", method: "card", appointmentDateLabel: "Tuesday, March 4", studioContactEmail: "studio@example.test", reference: ref }),
  }],
  buildPaymentReceiptEmail: [{ kind: "HELD", owner: "Sam + legal", why: "Lawyer-approved receipt strings (lib/billing/receipt-document.ts 'DO NOT PARAPHRASE'); proposal in privacy/PRIV-EMAIL-REST-END.json R1." }],
  renderReceiptEmail: [{ kind: "HELD", owner: "Sam + legal", why: "Same document as buildPaymentReceiptEmail." }],
};
const SEND_SITES: Record<string, string[] | { inline: string }> = {
  "lib/email/client.ts": { inline: "transport wrapper of the test site: sends what its callers built" },
  "lib/email/send-appointment.ts": [
    "buildClientConfirmationEmail", "buildPractitionerNotificationEmail", "buildCancellationEmail",
    "build24hReminderEmail", "build2hReminderEmail", "buildIntakeReminderEmail", "buildNoShowFollowupEmail",
    "buildPostcareEmail", "buildIntakeRequestEmail",
  ],
  "lib/email/notify-appointment-moved.ts": ["buildAppointmentMovedEmail"],
  "lib/email/client-cancel-confirmation.ts": ["buildCancellationEmail"],
  "lib/email/send-welcome.ts": ["buildStudioWelcomeEmail"],
  "lib/email/send-studio-welcome.ts": ["buildStudioWelcomeEmail"],
  "lib/legal/terms-notice-server.ts": ["buildTermsNoticeEmail"],
  "lib/email/send-texting-email.ts": ["buildTextingEmail"],
  "app/(app)/clients/[id]/sms-consent-request-actions.ts": {
    inline: "HON-93 text-consent request: built by lib/sms/consent-request.ts smsConsentRequestEmail, which names the studio as the one asking",
  },
  "lib/email/send-studio-invitation.ts": ["buildStudioInvitationEmail"],
  "lib/email/new-client-waitlist-send.ts": { inline: "transport wrapper: sends what its callers built" },
  "lib/waitlist/delivery/send.ts": ["buildWaitlistInvitationEmail", "buildWaitlistRecipientProofEmail"],
  "lib/waitlist/decline-owner-email.ts": ["buildWaitlistDeclineOwnerEmail"],
  "lib/waitlist/client-notices.ts": ["buildWaitlistInvitationReminderEmail", "buildWaitlistWithdrawnEmail"],
  "app/book/[slug]/signup-actions.ts": ["buildPortalMagicLinkEmail"],
  "app/book/[slug]/waitlist-actions.ts": ["buildNewClientWaitlistClientEmail", "buildNewClientWaitlistStudioEmail"],
  "lib/portal/magic-link.ts": ["buildPortalMagicLinkEmail"],
  "app/portal/login/actions.ts": ["buildPortalMagicLinkEmail"],
  "app/portal/portal-message-actions.ts": ["buildPortalReplyNotificationEmail"],
  "app/(app)/clients/[id]/portal-messages-actions.ts": ["buildPortalMessageNotificationEmail"],
  "app/(app)/settings/team/actions.ts": ["buildInvitationEmail"],
  "app/(app)/settings/messages/email-templates/actions.ts": {
    inline: "owner test send of a template preview: sample booking only, to the HONE_EMAIL_TEST_RECIPIENTS allowlist, subject prefixed [TEST]; rendered by lib/email/render, whose subject and preview rules tests/lib/email/render/render.test.ts pins",
  },
  "lib/billing/payment-receipt.ts": ["buildPaymentReceiptEmail"],
  "lib/subscriptions/send-notices.ts": {
    inline: "sandbox owner billing notices, restricted to the configured acceptance inbox; production subject/threading review belongs to HON-89 before activation",
  },
  "lib/billing/recorded-receipt-email.ts": ["buildPaymentReceiptEmail"],
  "lib/ops/alert-email.ts": {
    inline: "operator alert; subject is `[Hone CRITICAL] <event slug>`: grouping one failure class in one thread is intended, and it names no client, record or time",
  },
  "lib/platform-alerts/signup-alert.ts": {
    inline: "HON-84 internal signup alert to Hone's own operator, one per new studio; subject is `[Hone] New studio owner activated` (or #1878's paid-studio subject on the paid path) and names no studio, owner, client or record",
  },
  "lib/platform-leads/alert-delivery.ts": {
    inline: "LEAD-ALERT-01 operator alert to Hone's own operator about a Hone sales lead (never a studio's client); subject is `New Hone <demo request|early-access signup> (<received time>)`, rendered by lib/platform-leads/alert-email.ts, and names no person",
  },
};
function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(p);
  }
  return out;
}
const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join("/");
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
function discoveredBuilders(): string[] {
  const files = [
    ...walk(path.join(ROOT, "lib/email/templates")),
    path.join(ROOT, "lib/email/notify-appointment-moved.ts"),
  ];
  return files
    .flatMap((f) => [...strip(readFileSync(f, "utf8")).matchAll(/export\s+function\s+((?:build|render)\w*Email)\s*\(/g)].map((m) => m[1]))
    .sort();
}
function discoveredSendSites(): string[] {
  const files = [...walk(path.join(ROOT, "lib")), ...walk(path.join(ROOT, "app"))];
  return files
    .filter((f) => {
      const src = strip(readFileSync(f, "utf8"));
      return /(?<!function\s)\bsendEmailSafely\s*\(|\bemails\.send\s*\(|(?<!function\s)\bsendWaitlistEmailIdempotent\s*\(/.test(src);
    })
    .map(rel)
    .sort();
}
const normalized = (s: string) =>
  s.replace(/^\s*((re|fwd?|aw|sv)\s*:\s*)+/i, "").replace(/\s+/g, " ").trim().toLowerCase();
const GENERIC_SERVICE = String(/Electrolysis|Upper Lip/i);
function previewRest(html: string, text: string, subject: string): string[] {
  const leaks: string[] = [];
  for (const preview of [simulatedPreview(html), plainTextPreview(text)]) {
    leaks.push(...previewLeaks(subject, preview).filter((l) => l !== GENERIC_SERVICE));
    if (/Upper Lip/i.test(preview)) leaks.push("service (Upper Lip)");
  }
  return [...new Set(leaks)].sort();
}
describe("the sweep covers every email (derived from the source)", () => {
  it("every exported builder has a decision, and every decision names a real builder", () => {
    expect(Object.keys(DECISIONS).sort()).toEqual(discoveredBuilders());
  });
  it("every file that sends email is listed, and every listed file still sends", () => {
    expect(Object.keys(SEND_SITES).sort()).toEqual(discoveredSendSites());
  });
  it("nothing waits for #1051 any more: every decision is enforced", () => {
    expect([...ENFORCED_ON_1051]).toEqual([]);
  });
});
const entries = Object.entries(DECISIONS).flatMap(([name, ds]) => ds.map((d, i) => ({ name, i, d })));
describe("PER_EVENT: distinct events have distinct subjects; one event keeps one", () => {
  const perEvent = entries.filter((e) => e.d.kind === "PER_EVENT" && !ENFORCED_ON_1051.has(e.name));
  it.each(perEvent.map((e) => [`${e.name}#${e.i}`, e.d] as const))("%s", (_label, d) => {
    if (d.kind !== "PER_EVENT") throw new Error("unreachable");
    for (const studio of [SHORTEST, "Synthetic Studio"]) {
      const a = d.build(studio, "K3M9QX").subject;
      const b = d.build(studio, "P7R2TD").subject;
      expect(normalized(a), `${d.event}: two events, one subject`).not.toBe(normalized(b));
      expect(d.build(studio, "K3M9QX").subject).toBe(a);
    }
  });
});
describe("every built email: subject rule and preview at the shortest and a long studio name", () => {
  const buildable = entries.filter((e) => e.d.kind !== "HELD" && !ENFORCED_ON_1051.has(e.name));
  it.each(buildable.map((e) => [`${e.name}#${e.i}`, e.d] as const))("%s", (_label, d) => {
    for (const studio of [SHORTEST, "Synthetic Studio", LONG]) {
      const email = d.kind === "PER_EVENT" ? d.build(studio, "K3M9QX") : d.kind === "SUPERSEDES" ? d.build(studio) : null;
      if (!email) throw new Error("unreachable");
      for (const re of SUBJECT_FORBIDDEN) expect(email.subject, `${studio}: subject ${email.subject}`).not.toMatch(re);
      const day = (d.kind === "SUPERSEDES" && d.publicDay) || null;
      const [html, text] = [email.html, email.text].map((s) => (day ? s.replaceAll(day, "") : s));
      expect(previewRest(html, text, email.subject), `${studio}: preview`).toEqual([]);
    }
  });
});
describe("HELD and SUPERSEDES decisions are recorded with a reason", () => {
  it.each(entries.filter((e) => e.d.kind !== "PER_EVENT").map((e) => [`${e.name}#${e.i}`, e.d] as const))("%s", (_l, d) => {
    expect("why" in d && d.why.length > 20).toBe(true);
  });
  it("the shared forbidden list is the preview rule's", () => {
    expect(FORBIDDEN.length).toBeGreaterThan(SUBJECT_FORBIDDEN.length - 1);
  });
});
