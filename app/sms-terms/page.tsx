import type { Metadata } from "next";
import { H2, P, UL, PolicyLayout } from "@/app/_components/PolicyLayout";
import { marketingMetadata } from "@/lib/marketing/metadata";
import {
  APPOINTMENT_SMS_CONSENT_VERSION,
  APPOINTMENT_SMS_PROGRAM_NAME,
  APPOINTMENT_SMS_SUPPORT_EMAIL,
  APPOINTMENT_SMS_FREQUENCY,
  WAITLIST_SMS_FREQUENCY,
  APPOINTMENT_SMS_AUDIENCE,
  WAITLIST_SMS_AUDIENCE,
} from "@/lib/sms/appointment-sms-copy";

export const metadata: Metadata = marketingMetadata("/sms-terms");

export default function SmsTermsPage() {
  return (
    <PolicyLayout
      title="Hone SMS Terms"
      effectiveDate={`From the release of ${APPOINTMENT_SMS_CONSENT_VERSION}`}
      lastUpdated="December 9, 2026"
    >
      <H2 id="program">The program</H2>
      <P>
        Hone Care, Inc., a Delaware corporation (&ldquo;Hone&rdquo;), operates the Hone software. The studio decides whether to use text
        messages and which reminders to turn on; Hone sends them from one Hone phone number that it uses for every studio. Each text names
        the studio it is about.
      </P>
      <P>
        {APPOINTMENT_SMS_PROGRAM_NAME} are text messages that Hone sends on behalf of a studio that uses Hone, to a person who opted in on
        that studio&rsquo;s booking or waitlist page. They are not marketing messages.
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
        <li>
          Reply <strong>STOP</strong> (or STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT) to opt out. STOP opts that number out of every matching client and waitlist record at that time, across studios. Email may still be used.
          Because every studio uses the same Hone number, Hone checks those opt-outs before every appointment and waitlist text, for every
          studio.
        </li>
        <li>
          Replying <strong>START</strong> or UNSTOP does not turn Hone&rsquo;s texts back on: your carrier or Twilio may confirm that the
          number can receive messages again, but Hone keeps the opt-out and sends that number no further appointment or waitlist texts.
        </li>
      </UL>
      <H2 id="carriers">Carriers and delivery</H2>
      <P>
        Carriers are not liable for delayed or undelivered messages. Messages are delivered through Twilio, our service provider.
      </P>
      <H2 id="privacy">Privacy</H2>
      <P>
        Mobile numbers and text-message consent are not sold. No mobile information is shared with third parties or affiliates for
        marketing or promotional purposes. Text-message opt-in data and consent are not shared with any third party, except the service
        providers that store and deliver texts for us, or where the law requires it. See the{" "}
        <a className="underline" href="/privacy#appointment-text-messages">
          Privacy Policy
        </a>{" "}
        and the{" "}
        <a className="underline" href="/terms#appointment-text-messages">
          Terms
        </a>
        .
      </P>
    </PolicyLayout>
  );
}
