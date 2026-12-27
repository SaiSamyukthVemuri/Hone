import Link from "next/link";
import type { Metadata } from "next";
import { H2, P, UL, PolicyLayout } from "@/app/_components/PolicyLayout";
import { EarlierSmsTermsNote } from "@/app/_components/PreviousVersionNote";

export const dynamic = "error";

export const metadata: Metadata = {
  title: { absolute: "SMS Terms, November 22, 2026 | Hone" },
  description: "An earlier version of the Hone SMS Terms, kept for reference.",
  robots: { index: false },
};

export default function EarlierSmsTermsPage() {
  return (
    <PolicyLayout
      title="Hone SMS Terms"
      effectiveDate="From the release of appointment_sms_consent_v2"
      lastUpdated="November 22, 2026"
    >
      <EarlierSmsTermsNote />
      <H2 id="program">The program</H2>
      <P>
        Hone Care, Inc., a Delaware corporation (&ldquo;Hone&rdquo;), operates the Hone software. The studio decides whether to use text
        messages and which reminders to turn on; Hone sends them from a Hone phone number.
      </P>
      <P>
        Hone appointment and waitlist texts are text messages that Hone sends on behalf of a studio that uses Hone, to a person who opted in on
        that studio&rsquo;s booking or waitlist page. They are not marketing messages.
      </P>
      <UL>
        <li>
          <strong>Appointment texts:</strong> confirmations and reminders about a booking: usually up to 3 messages per booking (a confirmation and two reminders); a rescheduled booking starts again.
        </li>
        <li>
          <strong>Waitlist texts:</strong> usually one text when you join and one for each invitation to book.
        </li>
        <li>Appointment texts go to clients who opted in on that studio&apos;s booking form; they then cover that client&apos;s appointments at that studio, including ones the studio books for them.</li>
        <li>Waitlist texts are sent only to people who agreed: either by answering Yes on the studio&apos;s waitlist form, or by telling the studio they agree, which the studio then records in Hone for that studio&apos;s waitlist only.</li>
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
          <a className="underline" href="mailto:support@hone.care">
            support@hone.care
          </a>
          .
        </li>
        <li>
          Reply <strong>STOP</strong> (or STOPALL, UNSUBSCRIBE, CANCEL, END, QUIT) to opt out. STOP opts that number out of every matching client and waitlist record at that time, across studios. Email may still be used.
        </li>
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
