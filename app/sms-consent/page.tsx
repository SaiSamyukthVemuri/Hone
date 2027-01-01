import Link from "next/link";
import type { Metadata } from "next";
import { H2, H3, P, UL, PolicyLayout } from "@/app/_components/PolicyLayout";
import { marketingMetadata } from "@/lib/marketing/metadata";
import { AppointmentSmsConsent } from "@/components/sms/AppointmentSmsConsent";
import { WaitlistSmsConsentFieldset } from "@/components/sms/WaitlistSmsConsentFieldset";
import {
  APPOINTMENT_SMS_CONSENT_V1,
  APPOINTMENT_SMS_FREQUENCY,
  WAITLIST_SMS_FREQUENCY,
  APPOINTMENT_SMS_AUDIENCE,
  WAITLIST_SMS_AUDIENCE,
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_CONSENT_VERSION_V1,
  PUBLIC_SMS_EMAIL_CONTINUES,
  OLDER_ACCOUNT_HELP_REPLY,
  APPOINTMENT_SMS_CONSENT_VERSION_V2,
  appointmentSmsHelpReply,
  appointmentSmsConsentText,
  APPOINTMENT_SMS_PROGRAM_NAME,
  APPOINTMENT_SMS_SUPPORT_EMAIL,
  PUBLIC_SMS_OPT_OUT_LINES,
  SHARED_NUMBER_OPT_OUT_LINE,
  PUBLIC_SMS_OPT_OUT_REPLY_LINES,
  PUBLIC_SMS_OPT_OUT_WORDS,
  PUBLIC_SMS_SHARED_NUMBER_LINE,
  PUBLIC_SMS_START_LINES,
  PUBLIC_SMS_START_WORDS,
  PUBLIC_SMS_STOP_SCOPE,
} from "@/lib/sms/appointment-sms-copy";
import { SMS_TERMS_UPDATED } from "@/lib/sms/setup-consent";
import { policyDates, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import {
  HELD_WAITLIST_SMS_NOTICE_LINES,
  heldConsentText,
  sharedNumberStartException,
  sharedNumberStopException,
  SHARED_NUMBER_VERSION_NOTE,
  SHARED_NUMBER_WORDING_NOTE,
} from "@/lib/sms/shared-number-hold";
import {
  build24hReminderSms,
  build2hReminderSms,
  buildBookingConfirmationSms,
  buildWaitlistInvitationSms,
  buildWaitlistJoinAckSms,
} from "@/lib/sms/templates";
import { SMS_JOIN_CONSENT_TEXT_VERSION, SMS_OPERATIONAL_CONSENT_TEXT_VERSION } from "@/lib/waitlist/prospect-sms-consent";


export const metadata: Metadata = marketingMetadata("/sms-consent");

const SYNTHETIC_STUDIO = "Example Studio";
const SYNTHETIC_START = new Date("2030-06-04T18:30:00Z");
const TZ = "America/Toronto";
const EXAMPLE_LINK = "https://hone.care/example";

const samples: ReadonlyArray<{ title: string; body: string }> = [
  {
    title: "Confirmation, sent after booking (a rescheduled booking starts again)",
    body: buildBookingConfirmationSms({
      studioName: SYNTHETIC_STUDIO,
      startsAt: SYNTHETIC_START,
      timezone: TZ,
      intakeUrl: null,
      manageUrl: EXAMPLE_LINK,
    }),
  },
  {
    title: "Reminder, about 24 hours before",
    body: build24hReminderSms({
      studioName: SYNTHETIC_STUDIO,
      startsAt: SYNTHETIC_START,
      timezone: TZ,
      manageUrl: EXAMPLE_LINK,
    }),
  },
  {
    title: "Reminder, a few hours before (when a studio turns it on)",
    body: build2hReminderSms({
      studioName: SYNTHETIC_STUDIO,
      startsAt: SYNTHETIC_START,
      timezone: TZ,
      manageUrl: EXAMPLE_LINK,
    }),
  },
];

const waitlistSamples: ReadonlyArray<{ title: string; body: string }> = [
  { title: "Waitlist: acknowledgement, sent when someone who said Yes joins", body: buildWaitlistJoinAckSms({ studioName: SYNTHETIC_STUDIO }) },
  {
    title: "Waitlist: invitation to book, sent beside the invitation email",
    body: buildWaitlistInvitationSms({
      studioName: SYNTHETIC_STUDIO,
      invitationUrl: "https://hone.care/invitation/example",
      expiresAtLabel: "Friday, June 7 at 5:00 PM",
    }),
  },
];

const SCREENSHOTS: ReadonlyArray<{ file: string; alt: string; caption: string; width: number; height: number }> = [
  { file: "booking-form-sms-optin-unticked.png", alt: "The public booking form with the appointment text-message box, not ticked", caption: "Booking form: the appointment text-message box, never pre-ticked, with its disclosure and links.", width: 980, height: 1799 },
  { file: "booking-form-sms-optin-ticked.png", alt: "The public booking form with the appointment text-message box ticked by the client", caption: "Booking form: the same box after the client ticks it.", width: 980, height: 1799 },
  { file: "waitlist-join-form-sms-question.png", alt: "The waitlist join form with the text-message Yes/No question, neither chosen", caption: "Waitlist join form: the Yes/No question with neither answer chosen, and the notice beside it.", width: 980, height: 1500 },
  { file: "waitlist-join-form-sms-yes.png", alt: "The waitlist join form with Yes chosen", caption: "Waitlist join form: after the person answers Yes.", width: 980, height: 1500 },
  { file: "owner-record-consent-form.png", alt: "The studio owner's screen for recording consent a person gave the studio outside Hone", caption: "Studio owner screen: recording that a person told the studio they agree to waitlist texts, with where the evidence is and the day (or that the day is not known).", width: 631, height: 551 },
];

export default function SmsConsentPage() {
  return (
    <PolicyLayout
      title="Studio appointment text messages sent using Hone: how people opt in"
      effectiveDate={policyDates(PRIVACY_PUBLISHED_ON).draft ? policyDates(PRIVACY_PUBLISHED_ON).effective : SMS_TERMS_UPDATED}
      lastUpdated={SMS_TERMS_UPDATED}
    >
      <P>
        Hone is software, operated by Hone Care, Inc., a Delaware corporation, that studios use to manage appointments. When a client books online with a studio, they can choose to receive
        appointment confirmations and reminders by text message. This page shows exactly how that choice is offered, what is sent, and how
        to get help or stop. A studio sends text messages only once they are available for it. Until then it uses email, also for people who agreed to texts. It uses a made-up studio, &ldquo;{SYNTHETIC_STUDIO}&rdquo;, and no real person&rsquo;s details.
      </P>

      <H2 id="program">The program</H2>
      <UL>
        <li>
          <strong>Name:</strong> {APPOINTMENT_SMS_PROGRAM_NAME}. Each studio is the sender of its own texts and is named in each
          one. They leave from that studio&rsquo;s own approved number, or from Hone&rsquo;s shared notification number for some
          studios in Canada. Studios send them using Hone, their booking software.
        </li>
        <li>
          <strong>Purpose:</strong> appointment confirmations and reminders, and waitlist updates from a studio. No marketing or promotional texts.
        </li>
        <li>{APPOINTMENT_SMS_AUDIENCE}</li>
        <li>
          {WAITLIST_SMS_AUDIENCE} The join acknowledgement text goes only to people who answered Yes on the form.
        </li>
        <li>
          <strong>Frequency:</strong> appointment texts, {APPOINTMENT_SMS_FREQUENCY}. Waitlist texts, {WAITLIST_SMS_FREQUENCY}.
        </li>
        <li>
          <strong>Rates:</strong> message and data rates may apply.
        </li>
        <li>
          <strong>Help and opt-out:</strong> reply HELP for help, or STOP to opt out. {PUBLIC_SMS_STOP_SCOPE}{" "}
          {sharedNumberStopException()}
        </li>
        <li>
          <strong>Studio-specific consent:</strong> saying Yes on one studio&rsquo;s waitlist covers that studio&rsquo;s waitlist only; it does
          not subscribe anyone to other studios.
        </li>
        <li>
          <strong>Terms:</strong>{" "}
          <a className="underline" href="/sms-terms">
            SMS Terms
          </a>
          .
        </li>
      </UL>

      <H2 id="opt-in">Where and how a person opts in: appointment texts</H2>
      <P>
        On the studio&rsquo;s public booking page, in the booking form, the client sees the following optional box next to the phone number
        they enter. It is never pre-ticked, it is not required, and the client can book without it. This is the real form component, shown
        here read-only with a made-up studio name.
      </P>
      <P>A studio with its own approved number:</P>
      <div
        role="img"
        aria-label="The appointment text-message opt-in box exactly as shown on the booking form, unticked"
        className="rounded-md border p-4"
        style={{ borderColor: "var(--color-hairline-strong)" }}
      >
        <AppointmentSmsConsent text={appointmentSmsConsentText(SYNTHETIC_STUDIO)} checked={false} preview />
      </div>
      <P>{SHARED_NUMBER_WORDING_NOTE}</P>
      <div
        role="img"
        aria-label="The appointment text-message opt-in box for a studio on Hone's shared number, unticked"
        className="rounded-md border p-4"
        style={{ borderColor: "var(--color-hairline-strong)" }}
      >
        <AppointmentSmsConsent text={heldConsentText(SYNTHETIC_STUDIO)} checked={false} preview />
      </div>
      <P>
        Consent wording version: <strong>{APPOINTMENT_SMS_CONSENT_VERSION}</strong> for a studio&rsquo;s own number.{" "}
        {SHARED_NUMBER_VERSION_NOTE} Each applies to consents given under it.
      </P>

      <H3 id="earlier-wording">Wording shown before this version</H3>
      <P>
        Earlier consent was given under <strong>{APPOINTMENT_SMS_CONSENT_VERSION_V1}</strong>, which read: &ldquo;
        {APPOINTMENT_SMS_CONSENT_V1.label}&rdquo; with the note &ldquo;{APPOINTMENT_SMS_CONSENT_V1.helper}&rdquo;, or under{" "}
        <strong>{APPOINTMENT_SMS_CONSENT_VERSION_V2}</strong>, which read &ldquo;Text me appointment confirmations and reminders from Hone on
        behalf of [studio].&rdquo; Each is kept exactly as given and is not widened by the newer wording. If
        Hone did not record both the mobile number and the wording, the client must agree again before Hone sends them appointment texts.
      </P>

      <H2 id="waitlist-opt-in">Where and how a person opts in: waitlist texts</H2>
      <P>
        When a studio runs a waitlist for new clients, the join form asks the question below. Neither answer is preselected, and answering No
        still joins the waitlist with the same place in the queue. This is the real form component, shown read-only (nothing can be submitted
        from this page) with a made-up studio name.
      </P>
      <div
        role="img"
        aria-label="The waitlist text-message question exactly as shown on the join form, with no answer selected"
        className="rounded-md border p-4"
        style={{ borderColor: "var(--color-hairline-strong)" }}
      >
        <WaitlistSmsConsentFieldset questionId="sms-consent-preview-question" answer={null} preview />
      </div>
      <P>{SHARED_NUMBER_WORDING_NOTE}</P>
      <div
        role="img"
        aria-label="The waitlist text-message question for a studio on Hone's shared number, with no answer selected"
        className="rounded-md border p-4"
        style={{ borderColor: "var(--color-hairline-strong)" }}
      >
        <WaitlistSmsConsentFieldset questionId="sms-consent-preview-shared" answer={null} lines={HELD_WAITLIST_SMS_NOTICE_LINES} preview />
      </div>
      <P>
        The consent text that is stored with a Yes is <strong>{SMS_JOIN_CONSENT_TEXT_VERSION}</strong>: the question above. The notice under the
        question (sender, frequency, rates, HELP and STOP, and the links) sits next to that stored text; it does not change it. Earlier waitlist
        consents were given under {SMS_OPERATIONAL_CONSENT_TEXT_VERSION} or the same question, and are not widened.
      </P>

      <H3 id="studio-recorded">Waitlist consent recorded by the studio</H3>
      <P>
        A person can also tell a studio, outside Hone, that they agree to waitlist texts, and a studio owner can note that on the person&rsquo;s
        waitlist entry. Such a note is <strong>not</strong> a basis for texts: it carries no record of the wording the person agreed to, so Hone
        does not text on it. Hone texts a waitlist entry only after the person agrees themselves, on the studio&rsquo;s waitlist form
        or, where a studio&rsquo;s waitlist emails offer it, on the page they link to; until then, the waitlist reaches them by email.
      </P>

      <H2 id="screenshots">Screenshots of the real screens</H2>
      <P>
        These were captured from the real application, running against a test database, with a made-up studio (&ldquo;Example Studio&rdquo;) and made-up
        people. They contain no real client or studio data.
      </P>
      {SCREENSHOTS.map((shot) => (
        <figure key={shot.file} className="my-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/sms-consent/${shot.file}`} alt={shot.alt} width={shot.width} height={shot.height} className="h-auto w-full max-w-[640px] border" loading="lazy" />
          <figcaption className="mt-1 text-[13px]">{shot.caption}</figcaption>
        </figure>
      ))}

      <H2 id="sample-messages">Sample messages</H2>
      <P>These are produced by the same code that sends the real messages, from made-up details.</P>
      {samples.map((m) => (
        <div key={m.title}>
          <H3 id={m.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}>{m.title}</H3>
          <P>
            <span className="block rounded-md border p-3 font-mono text-[0.9375rem]" style={{ borderColor: "var(--color-hairline-strong)" }}>
              {m.body}
            </span>
          </P>
        </div>
      ))}
      <H3 id="waitlist-samples">Waitlist texts</H3>
      {waitlistSamples.map((m) => (
        <div key={m.title}>
          <H3 id={m.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}>{m.title}</H3>
          <P>
            <span className="block rounded-md border p-3 font-mono text-[0.9375rem]" style={{ borderColor: "var(--color-hairline-strong)" }}>
              {m.body}
            </span>
          </P>
        </div>
      ))}

      <H2 id="help-and-stop">Replying HELP, STOP and START</H2>
      <H3 id="reply-help">A person replies HELP (or INFO)</H3>
      <P>
        <span className="block rounded-md border p-3 font-mono text-[0.9375rem]" style={{ borderColor: "var(--color-hairline-strong)" }}>
          From a studio&rsquo;s own number, for example: {appointmentSmsHelpReply({ studioName: "Glow Studio", contact: "hello@glow.example" })}
        </span>
      </P>
      <P>
        <span className="block rounded-md border p-3 font-mono text-[0.9375rem]" style={{ borderColor: "var(--color-hairline-strong)" }}>
          From Hone&rsquo;s shared number: {OLDER_ACCOUNT_HELP_REPLY}
        </span>
      </P>
      <P>
        On a toll-free number, Twilio may answer HELP with its own standard reply; the reply shown here is Hone&rsquo;s own and is used
        where HELP reaches Hone.
      </P>
      <H3 id="reply-stop">A person replies {PUBLIC_SMS_OPT_OUT_WORDS}, or a plain request to stop</H3>
      {[...PUBLIC_SMS_OPT_OUT_LINES, SHARED_NUMBER_OPT_OUT_LINE, sharedNumberStopException(), PUBLIC_SMS_EMAIL_CONTINUES, ...PUBLIC_SMS_OPT_OUT_REPLY_LINES].map((line) => (
        <P key={line}>{line}</P>
      ))}
      <H3 id="reply-start">A person replies {PUBLIC_SMS_START_WORDS}</H3>
      {[...PUBLIC_SMS_START_LINES, `${PUBLIC_SMS_SHARED_NUMBER_LINE} ${sharedNumberStartException()}`].map((line) => (
        <P key={line}>{line}</P>
      ))}
      <P>
        Questions can also be sent to{" "}
        <a className="underline" href={`mailto:${APPOINTMENT_SMS_SUPPORT_EMAIL}`}>
          {APPOINTMENT_SMS_SUPPORT_EMAIL}
        </a>
        .
      </P>
      <H2 id="policies">Policies</H2>
      <P>
        <Link className="underline" href="/privacy#appointment-text-messages">
          Privacy Policy: appointment text messages
        </Link>
        {" · "}
        <a className="underline" href="/sms-terms">
          SMS Terms
        </a>
        {" · "}
        <a className="underline" href="/terms#appointment-text-messages">
          Terms: appointment text messages
        </a>
      </P>
    </PolicyLayout>
  );
}
