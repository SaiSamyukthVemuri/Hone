import Link from "next/link";
import type { Metadata } from "next";
import { H2, P, UL, PolicyLayout } from "@/app/_components/PolicyLayout";
import { marketingMetadata } from "@/lib/marketing/metadata";
import {
  APPOINTMENT_SMS_PROGRAM_NAME,
  APPOINTMENT_SMS_SUPPORT_EMAIL,
  APPOINTMENT_SMS_FREQUENCY,
  WAITLIST_SMS_FREQUENCY,
  APPOINTMENT_SMS_AUDIENCE,
  WAITLIST_SMS_AUDIENCE,
  PUBLIC_SMS_EMAIL_CONTINUES,
  PUBLIC_SMS_HELP_LINE,
  PUBLIC_SMS_OPT_OUT_LINES,
  SHARED_NUMBER_OPT_OUT_LINE,
  PUBLIC_SMS_SHARED_NUMBER_LINE,
  PUBLIC_SMS_OPT_OUT_REPLY_LINES,
  PUBLIC_SMS_START_LINES,
} from "@/lib/sms/appointment-sms-copy";
import { SMS_TERMS_UPDATED } from "@/lib/sms/setup-consent";
import { policyDates, PRIVACY_PUBLISHED_ON } from "@/lib/legal/policy-dates";
import { sharedNumberStartException, sharedNumberStopException } from "@/lib/sms/shared-number-hold";

export const metadata: Metadata = marketingMetadata("/sms-terms");

export default function SmsTermsPage() {
  return (
    <PolicyLayout
      title="SMS Terms for studios that use Hone"
      effectiveDate={policyDates(PRIVACY_PUBLISHED_ON).draft ? policyDates(PRIVACY_PUBLISHED_ON).effective : SMS_TERMS_UPDATED}
      lastUpdated={SMS_TERMS_UPDATED}
    >
      <H2 id="program">The program</H2>
      <P>
        Hone Care, Inc., a Delaware corporation (&ldquo;Hone&rdquo;), operates the Hone software that studios use to manage appointments.
        The studio is the sender. Where text messages are available for a studio, Hone may switch on confirmations and reminders for it. The
        studio&rsquo;s owner decides which of them stay on, in Settings. Its texts leave from the
        studio&rsquo;s own approved number, which Hone operates for it, or, for some studios in Canada, from a shared
        notification number that Hone operates. A studio with neither sends no texts.
      </P>
      <P>
        {APPOINTMENT_SMS_PROGRAM_NAME} are text messages that a studio sends, using Hone, from the studio&rsquo;s own approved number or
        from Hone&rsquo;s shared notification number, to a person who opted in as described below. Each text names the
        studio. They are not marketing messages.
      </P>
      <UL>
        <li>
          <strong>Appointment texts:</strong> confirmations and reminders about a booking: {APPOINTMENT_SMS_FREQUENCY}.
        </li>
        <li>
          <strong>Waitlist texts:</strong> {WAITLIST_SMS_FREQUENCY}.
        </li>
        <li>{APPOINTMENT_SMS_AUDIENCE}</li>
        <li>{WAITLIST_SMS_AUDIENCE}</li>
      </UL>
      <P>The number of messages varies with a person&rsquo;s appointments and waitlist activity.</P>
      <H2 id="opt-in">Opting in</H2>
      <P>
        Opting in is optional and never pre-selected. Consent is not a condition of booking or of joining a waitlist. You can see the exact
        opt-in steps on the{" "}
        <a className="underline" href="/sms-consent">
          opt-in evidence page
        </a>
        .
      </P>
      <H2 id="rates-help-stop">Rates, help and opting out</H2>
      <UL>
        <li>Message and data rates may apply.</li>
        <li>
          Reply <strong>HELP</strong> for help, or email{" "}
          <a className="underline" href={`mailto:${APPOINTMENT_SMS_SUPPORT_EMAIL}`}>
            {APPOINTMENT_SMS_SUPPORT_EMAIL}
          </a>
          .
        </li>
        <li>{PUBLIC_SMS_HELP_LINE}</li>
        {[
          ...PUBLIC_SMS_OPT_OUT_LINES,
          SHARED_NUMBER_OPT_OUT_LINE,
          sharedNumberStopException(),
          PUBLIC_SMS_EMAIL_CONTINUES,
          ...PUBLIC_SMS_OPT_OUT_REPLY_LINES,
          ...PUBLIC_SMS_START_LINES,
          `${PUBLIC_SMS_SHARED_NUMBER_LINE} ${sharedNumberStartException()}`,
        ].map((line) => (
          <li key={line}>{line}</li>
        ))}
      </UL>
      <H2 id="carriers">Carriers and delivery</H2>
      <P>
        Carriers are not liable for delayed or undelivered messages. Messages are delivered through Twilio, our service provider.
      </P>
      <H2 id="privacy">Privacy</H2>
      <P>
        Mobile numbers and text-message consent are not sold, and are not shared with third parties for marketing or promotional purposes. See the{" "}
        <Link className="underline" href="/privacy#appointment-text-messages">
          Privacy Policy
        </Link>{" "}
        and the{" "}
        <a className="underline" href="/terms#appointment-text-messages">
          Terms
        </a>
        .
      </P>
    </PolicyLayout>
  );
}
