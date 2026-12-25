import type { Metadata } from "next";
import {
  H2,
  H3,
  P,
  UL,
  PolicyLayout,
} from "@/app/_components/PolicyLayout";
import { PUBLIC_SMS_STOP_SCOPE, SHARED_NUMBER_OPT_OUT_LINE } from "@/lib/sms/appointment-sms-copy";
import { SMS_TERMS_UPDATED } from "@/lib/sms/setup-consent";
import { PolicyVersionNote } from "@/app/_components/PolicyVersionNote";
import { policyDates } from "@/lib/legal/policy-dates";

export const dynamic = "error";

export const metadata: Metadata = {
  title: { absolute: "Privacy Policy | Hone" },
  description:
    "How Hone collects, uses, stores, shares, and protects personal information.",
};

const EFFECTIVE_DATE = policyDates().effective;

const LAST_UPDATED = policyDates().published;

export default function PrivacyPolicyPage() {
  return (
    <PolicyLayout
      title={policyDates().draft ? "Draft: Hone Privacy Policy" : "Hone Privacy Policy"}
      effectiveDate={EFFECTIVE_DATE}
      lastUpdated={LAST_UPDATED}
    >
      <PolicyVersionNote name="policy" />

      <H2 id="who-we-are">1. Who we are</H2>
      <P>
        Hone is a software service for electrolysis and skincare practitioners
        to manage client records, appointments, treatment notes, and related
        practice operations.
      </P>
      <P>
        Hone is operated by <strong>Hone Care, Inc.</strong>, a Delaware corporation.
      </P>
      <P>
        For privacy-related questions, contact us at{" "}
        <a className="underline" href="mailto:privacy@hone.care">
          privacy@hone.care
        </a>
        .
      </P>

      <H2 id="scope">2. Scope</H2>
      <P>
        This policy describes how we collect, use, store, share, and protect
        personal information when you use Hone at hone.care or any subdomain.
        It applies to:
      </P>
      <UL>
        <li>
          <strong>Practitioners</strong> who sign up to use Hone to run their
          practice (&ldquo;Studio Owners&rdquo; and &ldquo;Practitioners&rdquo;)
        </li>
        <li>
          <strong>Clients</strong> of those practitioners whose information is
          entered into Hone by the practitioner
        </li>
        <li>
          <strong>Prospective clients</strong> who give a studio their details
          through its public Hone booking page before becoming a client at all, in particular by joining a studio&rsquo;s new-client waitlist.
          You are covered by this policy from the moment you submit that form,
          whether or not you ever book, and whether or not a practitioner has
          ever entered anything about you
        </li>
      </UL>
      <P>
        We process data on behalf of practitioners. Practitioners are the{" "}
        <strong>data controllers</strong> of their clients&rsquo; and
        prospective clients&rsquo; information. Hone is the{" "}
        <strong>data processor</strong>.
      </P>

      <H2 id="personal-information-we-collect">
        3. Personal information we collect
      </H2>

      <H3 id="from-practitioners-directly">From practitioners directly</H3>
      <UL>
        <li>Name, email address, phone number</li>
        <li>
          Sign-in details: your email address, when you sign in and, if you sign in
          with Google, the name, picture and account number that Google gives us.
          Hone has no passwords. Our authentication provider may keep a random
          password record that it makes by itself. Nobody receives it or signs in
          with it
        </li>
        <li>Studio name, business address, business contact info</li>
        <li>
          Billing information, if you sign up for a Hone plan: your name, email
          address, studio name, plan and studio country; your subscription&rsquo;s
          status and dates; which invoices were paid or not paid; which billing
          emails we sent you; when you accepted our Terms and Privacy Policy, and
          which version; and Stripe&rsquo;s reference numbers
        </li>
      </UL>
      <P>
        Stripe collects and keeps your card details, your business name,
        your billing address with its country and state or province, and any
        business tax ID you add. Stripe uses the address, the tax ID and the
        plan to calculate any tax on your subscription. Hone reads from
        Stripe your card type, last four digits and expiry date, your
        billing country and state or province, your tax ID, and your
        invoices with their dates, discounts, credits, tax and totals and
        their payment and refund status. We use this to show you your
        billing and to check and correct it. Hone does not store full card
        numbers.
      </P>

      <H3 id="from-practitioners-about-clients">
        From practitioners about their clients
      </H3>
      <UL>
        <li>Client name, contact information (email, phone, address)</li>
        <li>Date of birth, gender, pronouns</li>
        <li>Skin type, Fitzpatrick classification, allergies, contraindications</li>
        <li>Treatment notes, session records, photos (if uploaded)</li>
        <li>Appointment history, treatment plans, treatment goals</li>
        <li>Emergency contact information</li>
        <li>Health intake responses</li>
      </UL>

      <H3 id="from-prospective-clients">
        From prospective clients directly
      </H3>
      <P>
        When a studio is taking new clients by waitlist, its public booking page
        offers a short form instead of the booking flow. If you fill that form
        in, <strong>you</strong> give us the information. No practitioner
        enters it, and you do not need an account. We collect:
      </P>
      <UL>
        <li>Your name and email address</li>
        <li>Your phone number, which is required so the studio can contact you</li>
        <li>
          Whether you agree to text messages about the waitlist and appointments
          offered from it
        </li>
        <li>Which studio&rsquo;s waitlist you joined, and when</li>
        <li>
          Where the studio keeps its waitlist with us, whether you are still
          waiting, or have been removed from that waitlist by the studio
        </li>
      </UL>
      <P>
        We also keep records of text-message permission you gave directly to the
        studio, including who recorded it, when, the agreed scope, an evidence
        reference, and the date permission was given if known.
        The waitlist form does not ask for health
        information, and joining a waitlist does not create a client record, an
        appointment, or an intake form for you.
      </P>

      <H3 id="automatically-when-you-use-hone">
        Automatically when you use Hone
      </H3>
      <UL>
        <li>IP address, browser type, device information</li>
        <li>Pages visited, actions taken, timestamps</li>
        <li>Cookies and similar technologies for authentication and session management</li>
      </UL>

      <H3 id="from-third-parties">From third parties</H3>
      <UL>
        <li>Authentication providers (Google) if you sign in with them</li>
        <li>Payment processors for billing confirmation</li>
      </UL>

      <H3 id="sensitive-health-information">Sensitive health information</H3>
      <P>
        Some of the information that practitioners enter about their clients is{" "}
        <strong>sensitive health information</strong>, including:
      </P>
      <UL>
        <li>Allergies and contraindications</li>
        <li>Skin conditions and Fitzpatrick skin type</li>
        <li>Treatment notes and clinical observations</li>
        <li>Health intake responses (medical history, medications, conditions)</li>
        <li>Photographs of skin or treatment areas</li>
      </UL>
      <P>
        Sensitive health information receives enhanced protection under
        Canadian privacy law and our practices:
      </P>
      <UL>
        <li>
          Practitioners must obtain <strong>explicit, informed consent</strong>{" "}
          from clients before entering sensitive health information into Hone
        </li>
        <li>
          Inside Hone, access controls keep this information visible only to
          authorized members of the client&rsquo;s own studio. Section 4 says when
          our own staff may open it
        </li>
        <li>
          Practitioners are responsible for handling this information in
          accordance with applicable health information privacy laws in their
          jurisdiction
        </li>
        <li>
          Clients have the right to know what sensitive health information
          their practitioner has stored about them and to request access
          through their practitioner
        </li>
      </UL>
      <P>
        If you are a client and have concerns about sensitive health
        information stored about you in Hone, contact your practitioner
        directly. If your practitioner does not respond, you may also contact
        us at privacy@hone.care.
      </P>

      <H2 id="how-we-use-personal-information">
        4. How we use personal information
      </H2>
      <P>We use personal information to:</P>
      <UL>
        <li>Provide the Hone service to practitioners</li>
        <li>Authenticate users and secure accounts</li>
        <li>
          Send appointment reminders and confirmations on behalf of
          practitioners (only when the practitioner has enabled this)
        </li>
        <li>
          Run a studio&rsquo;s new-client waitlist on its behalf, and let that
          studio contact you about availability if you joined it
        </li>
        <li>Process payments and billing</li>
        <li>Respond to support requests</li>
        <li>Detect and prevent fraud, abuse, and security incidents</li>
        <li>Comply with legal obligations</li>
        <li>
          See how Hone is used, find errors and improve the service, as section 7.1
          describes
        </li>
      </UL>
      <P>
        <strong>We do not:</strong>
      </P>
      <UL>
        <li>Sell personal information to third parties</li>
        <li>Use client health information for advertising</li>
        <li>Train machine learning models on practitioner or client data</li>
        <li>
          Open client or clinical records, except as &ldquo;Access by our own
          staff&rdquo; below allows
        </li>
      </UL>
      <H3 id="access-by-our-staff">Access by our own staff</H3>
      <UL>
        <li>
          <strong>Account information.</strong> To run Hone, our staff see a
          studio&rsquo;s name, its team and their email addresses, its setup and its
          billing, and payments or errors that need checking. These can carry an
          internal reference number for a client. This is ordinary administration.
        </li>
        <li>
          <strong>Client and clinical records.</strong> Our staff open these only
          when the studio has given permission for a support request, or when the
          law requires it. For a support request we write down the reason, which
          records, for how long, and who opened them. The studio can withdraw its
          permission at any time.
        </li>
      </UL>

      <H3 id="appointment-text-messages">Appointment text messages</H3>
      <P>
        If you tick the text-message box when you book online, or on a consent
        page the studio sent you by email,{" "}
        <strong>the studio you booked with sends you text messages, using Hone</strong>:
        appointment confirmations and reminders only. Nothing else is sent
        under this consent, and no marketing or promotional texts are sent.
        Appointment texts go to clients who agreed on that studio&rsquo;s
        booking form, or on a consent page the studio sent them by email; they then cover that client&rsquo;s appointments at that
        studio, including ones the studio books for them.
      </P>
      <P>
        If a studio runs a waitlist for new clients, that studio also texts you,
        using Hone, about that waitlist only: usually one text when
        you join and one for each invitation to book. Waitlist texts are sent
        only to people who agreed themselves, on the studio&rsquo;s waitlist
        form or on the page a waitlist email from that studio links to. A
        consent a studio records on someone&rsquo;s
        behalf is not enough on its own. Your
        agreement applies to that studio&rsquo;s waitlist only; it does not
        subscribe you to other studios. Answering No still joins the waitlist, with email used
        instead. Rates, HELP and STOP work as described below, and the full
        program terms are at /sms-terms.
      </P>
      <UL>
        <li>
          <strong>When:</strong> a confirmation after you book, plus a
          reminder about 24 hours before and another a few hours before, when
          the studio has those reminders turned on. That is usually up to 3
          messages per booking (a confirmation and two reminders); a
          rescheduled booking starts again, and the number depends on your
          appointments and waitlist activity.
        </li>
        <li>
          <strong>Rates:</strong> message and data rates may apply, as charged
          by your mobile carrier.
        </li>
        <li>
          <strong>Help and opting out:</strong> reply <strong>HELP</strong> for
          how to opt out and where to get help, or email Hone support at support@hone.care. Reply <strong>STOP</strong> at any
          time to opt out. {PUBLIC_SMS_STOP_SCOPE} Hone&rsquo;s shared number works differently. The{" "}
          <a className="underline" href="/sms-terms">
            SMS Terms
          </a>{" "}
          say how. Email may still be used for
          appointment messages. See section 9 for what we keep so that we can
          honour it.
        </li>
        <li>
          <strong>Not a condition of booking:</strong> the box is optional and
          never pre-ticked, and you can book without it.
        </li>
        <li>
          <strong>Who decides and who sends:</strong> the studio is the
          sender. It decides whether to use text messages and which reminders
          to turn on. A studio texts from its own verified
          toll-free number, which Hone operates for it. A studio in Canada can instead
          text from Hone&rsquo;s shared number after Hone approves it; Hone
          sends those texts on the studio&rsquo;s behalf.
          Hone&rsquo;s software handles your reply. A studio with no number
          approved for it sends no texts.
        </li>
        <li>
          <strong>Your choice:</strong> opting in is optional. Consent you gave
          earlier stays under the wording it was given under; newer wording
          applies only to consents given from now on. We keep your mobile
          number with your booking or waitlist record, and a record of when and
          where you agreed.
        </li>
        <li>
          <strong>Who handles them:</strong> we use Twilio, our service
          provider, to deliver the texts. A studio&rsquo;s own toll-free
          number is verified by the carrier through Twilio, and the shared
          number is Hone&rsquo;s. We do not sell your mobile number or
          your text-message consent, and we do not share them with third
          parties for marketing or promotional purposes.
        </li>
      </UL>

      <H2 id="where-we-store-data">5. Where we store data</H2>
      <P>
        Personal information is stored on infrastructure provided by{" "}
        <strong>Supabase</strong>, hosted in{" "}
        <strong>AWS US-East-1 (Northern Virginia, United States)</strong>.
      </P>
      <P>
        This means data may be transferred to and stored outside of Canada. The
        United States has different privacy laws than Canada, and US
        authorities may have legal access to data stored in the US under US
        law.
      </P>
      <P>
        We selected this provider because it offers strong security,
        reliability, and the technical features needed to operate Hone.
      </P>
      <P>
        Practitioners and clients in Canada should be aware that by using Hone,
        their information is transferred to and processed in the United States.
      </P>

      <H2 id="how-we-share-personal-information">
        6. How we share personal information
      </H2>
      <P>We share personal information only as follows:</P>
      <P>
        <strong>With service providers</strong> who help us operate Hone:
      </P>
      <UL>
        <li>Supabase (database and authentication)</li>
        <li>Vercel (web hosting, and statistics on page visits and speed)</li>
        <li>Resend (transactional email delivery)</li>
        <li>Cloudflare (Turnstile, a check on our sign-up and sign-in pages that a person and not a program sends the form)</li>
        <li>Twilio (SMS delivery, and verification of a studio&rsquo;s own toll-free number, when enabled by practitioner). To verify a number, Twilio may use its identity partner, Persona, to check the studio owner&rsquo;s identity.</li>
        <li>
          Stripe (your clients&rsquo; payments, when you turn them on, and your
          studio&rsquo;s Hone subscription). For a subscription, Stripe processes
          the payments, calculates any tax, manages the renewals and makes the
          invoices and receipts.
          We also use these records to meet our financial record-keeping
          obligations. We send Stripe your account email, the plan you choose, your
          studio&rsquo;s country, and internal identifiers for your account and
          purchase. We do not send it client records, treatment notes or health
          information, for your subscription or to calculate tax.
        </li>
        <li>
          Google (sign-in, if you choose it, and the calendar connection, if a
          practitioner turns it on). Google Calendar receives the time of an
          appointment under the title &ldquo;Hone appointment&rdquo;, without client
          details
        </li>
        <li>PostHog (statistics on how Hone is used, see section 7.1)</li>
        <li>Sentry (error and performance reports, see section 7.1)</li>
        <li>
          Upstash (short-term limits against abuse). It receives a hashed form of an
          IP address or email address, not the address itself, internal reference
          numbers and the name in a studio&rsquo;s booking link
        </li>
      </UL>
      <P>
        <strong>When required by law</strong>, such as in response to a valid
        court order, subpoena, or government request, after legal review.
      </P>
      <P>
        <strong>With clients of practitioners</strong>, at the
        practitioner&rsquo;s direction (e.g., appointment confirmation emails
        sent to a client).
      </P>
      <P>
        <strong>With the studio whose waitlist you joined.</strong> A waitlist
        request belongs to that one studio: we handle it for that studio alone,
        it is visible only to that studio, and it is not shared with any other
        studio on Hone.
      </P>
      <P>
        <strong>What happens to your request depends on the studio.</strong> A
        studio&rsquo;s new-client waitlist is either kept with us as a stored
        record, or not kept by us at all. Which applies is a setting on the
        studio, not on you, and it can change. Ask the studio, or write to{" "}
        <strong>privacy@hone.care</strong>, and we can tell you how that
        studio&rsquo;s waitlist is handled <strong>now</strong>. We do not
        record, for each request, which handling was in force when it was made, so for an earlier request we may not be able to establish
        afterwards which of the two applied.
      </P>
      <P>
        <strong>Where the waitlist is kept with us</strong>, your entry is
        recorded when you submit it. We also try to notify that studio by email
        so it can act on your request sooner, and to send you an
        acknowledgement that you joined. Those emails are{" "}
        <strong>attempted, not guaranteed</strong>: a message can fail to send
        or fail to arrive, and a studio may have no email address set up to
        receive one. <strong>Your entry is stored either way.</strong> A
        notification that never arrives does not mean your request was not
        recorded.
      </P>
      <P>
        <strong>Where it is not kept with us</strong>, we keep no waitlist
        entry for you at all. Instead we <strong>attempt to send</strong> your
        details to the studio by email, and that message is the request itself
        rather than a notification about a record on our side. What we can
        confirm is that our email service accepted the message for sending; that
        is not the same as the studio receiving it, and we cannot promise it
        arrives. Where it does arrive, the studio may keep it under its own
        practices, but we cannot tell you that such a copy exists.
      </P>
      <P>
        <strong>What we tell you when that attempt does not clearly succeed</strong>{" "}
        depends on what we actually know. If we know the request was not sent, for example because there is no studio email address available,
        or because the send cannot be started or is refused, we tell you
        the request did not go through. If the outcome is uncertain instead,
        meaning we tried and could not establish what happened, we tell you we
        could not confirm your request, and ask you to contact the studio
        before trying again. We do not describe an uncertain outcome as a
        failure, and in neither case do we tell you that you joined.
      </P>
      <P>
        Under either handling, joining a waitlist does not create an
        appointment, a client record, or an intake form for you.
      </P>
      <P>
        <strong>In connection with a business transfer</strong>, such as a
        merger or sale of assets, with notice to affected users.
      </P>
      <P>
        Hone does not sell your personal information and does not share it for
        Hone&rsquo;s own marketing. A studio may enable optional marketing or
        analytics integrations for its own booking pages; where enabled and
        consented, limited non-clinical booking event data may be shared with
        that studio&rsquo;s configured provider, as described in Section 7.
      </P>

      <H2 id="cookies-and-tracking">7. Cookies and tracking</H2>
      <P>We use cookies for:</P>
      <UL>
        <li>Authentication (keeping you signed in, and recognizing your browser)</li>
        <li>
          Session management (for example the studio you selected, or a booking you
          started)
        </li>
        <li>Security (preventing cross-site request forgery)</li>
      </UL>
      <P>
        We also keep a few display choices, such as your calendar view, in your
        browser&rsquo;s own storage.
      </P>
      <P>
        Hone does not enable advertising or cross-site behavioral tracking by
        default, and Hone itself does not use third-party advertising cookies to
        target you across the web.
      </P>

      <H3 id="how-hone-measures-its-service">
        7.1 How Hone measures its own service
      </H3>
      <P>
        We measure how Hone is used and where it fails. This is about Hone itself.
        It is not advertising, and it is separate from the integrations a studio can
        turn on under section 7.2. None of it sets a cookie or records your screen.
      </P>
      <UL>
        <li>
          <strong>PostHog, on our public pages.</strong> On pages such as the home
          page, pricing and this policy, PostHog receives page views and clicks, the
          page address, the page you came from, campaign tags, and your browser and
          device type. We do not pass on your IP address. Nothing is sent from your
          browser to PostHog on booking pages, client pages or in the signed-in app.
        </li>
        <li>
          <strong>PostHog, from our server.</strong> When a team member uses Hone or a
          client books online, our server sends a short list of events: for example
          that someone signed in, a client was added, an appointment was booked, a
          session was started, or a payment was taken or refunded. An event carries
          the internal ID of the team member or studio, the team member&rsquo;s role,
          and for a session the type of treatment. It carries no names, contact
          details, client IDs, notes or amounts. An internal ID is not a name, but we
          can link it to an account, so this information is not anonymous.
        </li>
        <li>
          <strong>Vercel.</strong> Counts page visits and measures page speed on our
          public pages, booking pages and in the signed-in app. Record IDs and studio
          names are removed from page addresses first, and pages opened from a
          private link are left out.
        </li>
        <li>
          <strong>Cloudflare Turnstile.</strong> When this check is on, our sign-up
          and sign-in pages load it from Cloudflare. It reads technical details of
          your browser and your IP address to tell people from programs. It does not
          receive what you type.
        </li>
        <li>
          <strong>Sentry.</strong> Receives reports of errors and a sample of speed
          measurements from your browser and our server. Before a report is sent,
          automatic filters remove cookies, IP addresses, record IDs, email
          addresses, phone numbers and fields with names, notes or health
          information. In rare cases an error message can still contain personal
          information that a filter does not recognize.
        </li>
      </UL>
      <P>
        PostHog and Sentry process this information in the United States.
      </P>

      <H3 id="studio-marketing-integrations">
        7.2 Optional studio-enabled marketing and analytics integrations
      </H3>
      <P>
        A studio may choose to enable third-party marketing or analytics
        integrations for its own booking pages and ads, for example Meta,
        Google, TikTok, Pinterest, LinkedIn, Microsoft Ads, or similar
        providers. Where a studio enables such an integration and, where
        applicable, you consent, Hone may send limited booking or conversion
        event information to the studio&rsquo;s configured provider, and may
        process these events on the studio&rsquo;s behalf.
      </P>
      <P>
        The pixel, tag, dataset, token, or ad account used belongs to the
        studio, not to Hone, unless we state otherwise. Hone does not mix one
        studio&rsquo;s conversion data with another&rsquo;s. You can still
        complete a booking even if you decline non-essential marketing tracking,
        subject to any separate cookie choices on the studio&rsquo;s own website.
      </P>
      <P>
        When such an integration is enabled and consented, Hone may send only
        minimal, non-clinical conversion data, which may include:
      </P>
      <UL>
        <li>the event name or type (for example, that a booking was confirmed)</li>
        <li>the event time and a booking-derived event identifier</li>
        <li>the booking page address (event source URL)</li>
        <li>
          a hashed email address, where consent and configuration permit. A
          phone number or text-message consent given for appointment texts is
          never included.
        </li>
        <li>
          a generic service category only, such as consultation, electrolysis,
          laser, or other
        </li>
        <li>
          basic browser context such as IP address or user agent, only where
          legally permitted and collected as part of the booking request
        </li>
      </UL>
      <P>
        Hone does not send sensitive clinical information to marketing or
        analytics providers. In particular, Hone does not send:
      </P>
      <UL>
        <li>intake answers or other health information</li>
        <li>treatment notes or appointment notes</li>
        <li>contraindications or allergies</li>
        <li>body areas or treatment photos</li>
        <li>cancellation reasons</li>
        <li>exact, sensitive service names</li>
        <li>raw access tokens or portal links</li>
      </UL>

      <H2 id="your-rights-under-pipeda">8. Your rights under PIPEDA</H2>
      <P>
        If you are in Canada, you have the following rights under the Personal
        Information Protection and Electronic Documents Act (PIPEDA):
      </P>
      <UL>
        <li>
          <strong>Right to access</strong> the personal information we hold
          about you
        </li>
        <li>
          <strong>Right to correct</strong> inaccurate or incomplete
          information
        </li>
        <li>
          <strong>Right to withdraw consent</strong> to certain uses (subject
          to legal or contractual restrictions)
        </li>
        <li>
          <strong>Right to file a complaint</strong> with the Office of the
          Privacy Commissioner of Canada
        </li>
      </UL>
      <P>
        To exercise any of these rights, contact us at{" "}
        <strong>privacy@hone.care</strong>. We will respond within 30 days.
      </P>
      <P>
        If you are a client of a practitioner using Hone, please contact your
        practitioner first for access or correction requests, as they are the
        data controller of your information. We will assist your practitioner
        in fulfilling your request.
      </P>
      <P>
        <strong>If you joined a studio&rsquo;s new-client waitlist</strong> and
        no longer want to be on it, or want to know what that studio holds about
        you, contact the studio. It is the controller of your request and
        can remove you. You may also write to{" "}
        <strong>privacy@hone.care</strong>, and we will assist. Where we hold a
        waitlist entry for you we can find it and act on it. Where we kept none,
        there is nothing on our side to look up, and we may not be able to tell
        you afterwards which handling applied or whether the message reached the
        studio. You do not need
        an account with us to make either request.
      </P>

      <H2 id="data-retention">9. Data retention</H2>
      <P>We keep personal information for these reasons:</P>
      <UL>
        <li>The practitioner&rsquo;s account is active</li>
        <li>We need it to provide the service</li>
        <li>
          Legal or regulatory obligations require it (typically up to 7 years for
          billing records)
        </li>
      </UL>
      <P>
        When a practitioner closes their account, their data is retained so the
        account can be recovered and so we can meet our legal and
        record-keeping obligations. Practitioners may request deletion in
        writing at <strong>privacy@hone.care</strong>. We review
        permanent-deletion requests and respond based on what can be deleted,
        subject to applicable legal and professional record-retention
        requirements. Section{" "}
        <a href="/terms#data-export" className="underline">
          16 of the Terms
        </a>{" "}
        says how a studio gets a copy of its data before its account is closed and
        for 30 days after.
      </P>
      <P>
        When a client is deleted by their practitioner in Hone, the record is{" "}
        <strong>archived</strong>, marked as deleted and hidden from everyday
        use, but retained for audit and clinical-record purposes. Archiving is
        not the same as permanent erasure: the record remains in our systems,
        and in backups, unless and until it is permanently deleted following a
        request we have reviewed and actioned.
      </P>
      <P>
        Hone does not yet have a set retention period for each kind of record. We
        do not currently operate an automatic timed purge that permanently erases
        archived records or expires backup copies on a fixed schedule. This is a
        limit of the present product. It is not a decision to keep information for
        ever. Requests for permanent deletion are handled by hand, case by case,
        through the process above, or through your practitioner where they are the
        controller of the record. After a deletion, copies can remain in backups,
        and we do not promise a date for those.
      </P>
      <P>
        A few short-lived items are erased automatically: the purchase details of
        a sign-up that was never finished, 30 days after its last activity (your
        sign-in with its email address stays until you ask us to delete it); a draft of a client note that was
        never saved to the record, 14 days after its last change; and the answer someone gives when they decline
        a waitlist invitation, 90 days after it was given at the latest.
      </P>
      <P>
        <strong>Text-message opt-outs.</strong> When you reply STOP to a text
        from a studio that uses Hone, or send a clear request such as
        &ldquo;stop texting me&rdquo;, we keep a short record so that we keep
        honouring it: your phone number, the studio number you replied to (when
        we can tell which), whether you sent STOP or START, the time, and the
        text provider&rsquo;s message ID. We do not keep the words of your
        reply. {SHARED_NUMBER_OPT_OUT_LINE} This record is not held in any one studio&rsquo;s or
        client&rsquo;s file. It stays when a studio archives or deletes a client
        record, when a client record is erased, and when a studio closes,
        because it is what stops texts to you again, including if your number
        is later added to a new client or waitlist record. Section 4 says which
        numbers a STOP covers.
      </P>
      <P>
        Where START works, it lifts the block for texts from that number you
        have already agreed to receive, appointment and waitlist texts alike;
        it does not delete the record, and it does not give consent you did not
        give. Because the record exists, we never send a verification code by
        text to a phone that has ever replied STOP, even after a START; you can
        use email instead. A studio&rsquo;s waitlist texts also stay off where
        you chose email only for its waitlist; see{" "}
        <strong>Choosing texts or email for a waitlist</strong> below.
      </P>
      <P>
        We keep this record for as long as Hone sends text messages and do not
        set a fixed deletion date.
      </P>
      <P>
        Because this record is what keeps us from texting you again, we keep it
        even when you ask us to delete your information. You can still email
        privacy@hone.care with questions about it. We keep only what we need to
        honour your opt-out.
      </P>
      <P>
        <strong>Choosing texts or email for a waitlist.</strong> The waitlist
        emails of a studio that has its own number may include a link to choose
        how that studio reaches you about its waitlist: by text, or by email
        only. To choose texts, you enter a code we text to the number on your
        waitlist entry. We send a code only when you ask for one on that page,
        and never to a phone that has ever replied STOP, even after a START:
        texting START to the studio&rsquo;s own number turns its texts back on
        by itself, a code never does, and email only is always available. If
        you choose email only, that studio sends its waitlist messages,
        including any offer of an appointment, by email and not by text. Either
        way we keep a record of your choice: a keyed fingerprint of your number
        (never the number itself), the exact wording shown, the time, and the
        studio. Each code request is recorded with the same fingerprint, so we
        can limit how often codes are sent. These records are deleted with your
        waitlist entry. They never change an opt-out or appointment texts.
      </P>
      <P>
        <strong>Text-message consent.</strong> If you agree to appointment
        texts on a booking form, or on a consent page the studio sent you by
        email, on or after {SMS_TERMS_UPDATED}, we keep a record of your
        agreement for that studio: your phone number, which texts you agreed
        to, the exact wording you saw and its version, and the time. It is kept
        with the client record, so it is archived with it and removed if that
        record is permanently deleted. A log entry for each STOP we act on is
        kept in the studio&rsquo;s activity log, showing the time.
      </P>
      <P>
        Twilio keeps the verification details of a studio&rsquo;s toll-free
        number, such as the studio&rsquo;s business details and sample
        messages, under its own privacy policy, and Hone cannot promise to
        delete them there. See{" "}
        <a className="underline" href="https://www.twilio.com/en-us/legal/privacy">
          Twilio&rsquo;s privacy policy
        </a>
        .
      </P>
      <P>
        A <strong>stored new-client waitlist entry</strong>, one held for
        a studio whose waitlist is kept with us, as section 6 describes,
        is kept for as long as the studio keeps it. When a studio removes
        someone from its waitlist, the entry is marked as removed and retained
        as a record that the request was made and acted on, rather than erased (the same archiving distinction described above). We do not
        currently run an automatic timed purge of waitlist entries, and we do
        not claim any fixed retention period for them. Permanent deletion is
        handled case by case through the process above.
      </P>
      <P>
        Where a studio&rsquo;s waitlist is <strong>not</strong> kept with us,
        we keep no waitlist entry for you, so there is nothing on our side to
        retain and nothing for us to delete. We attempt to send your request to
        the studio by email. If that message arrives, copies of it may remain in
        the studio&rsquo;s systems and in the email systems that carried it,
        under their retention practices rather than ours. We cannot promise it
        arrived, and we cannot tell you that any such copy exists. Ask the
        studio to remove you, and we will not claim to delete a record we
        never held.
      </P>
      <P>
        Deletion can also be constrained by law and by professional
        record-retention obligations. Electrolysis and laser treatment records
        are clinical records, and practitioners are frequently required to
        retain them for a minimum period. Where such an obligation applies, we
        will retain the data for at least as long as it requires. When it ends, the
        data is not deleted automatically. We delete it after a request that we have
        reviewed, as described above.
      </P>

      <H2 id="security">10. Security</H2>
      <P>We protect personal information with:</P>
      <UL>
        <li>TLS encryption for data in transit</li>
        <li>
          Row-level security so practitioners only access their own
          studio&rsquo;s data
        </li>
        <li>
          Sign-in through Supabase Auth, with a link or a code that we email to you,
          or with Google. You never choose a password for Hone, and we never see one
        </li>
        <li>We review security-sensitive changes before deployment</li>
      </UL>
      <P>
        Hone does not claim HIPAA compliance. No system is completely secure. If we become aware of a security breach
        affecting your personal information, we will notify you and applicable
        regulators as required by law.
      </P>

      <H2 id="childrens-privacy">11. Children&rsquo;s privacy</H2>
      <P>
        Hone is intended for use by adult practitioners. Practitioners may
        store information about minor clients, but only as authorized by the
        minor&rsquo;s parent or guardian as part of their professional
        services.
      </P>
      <P>
        We do not knowingly collect personal information directly from children
        under 16. If you believe we have, contact privacy@hone.care.
      </P>

      <H2 id="international-users">12. International users</H2>
      <P>
        Hone is operated from Canada with infrastructure in the United States.
        If you access Hone from outside Canada or the US, you consent to the
        transfer of your information to these jurisdictions.
      </P>
      <P>
        We do not currently target users in the European Economic Area, United
        Kingdom, or other jurisdictions with specific data residency
        requirements. If you are in one of these regions and have concerns,
        contact us before signing up.
      </P>

      <H2 id="changes-to-this-policy">13. Changes to this policy</H2>
      <P>
        We may update this policy from time to time. Material changes will be
        communicated via email to account holders at least 30 days before
        taking effect. The current version is always available at
        hone.care/privacy.
      </P>
      <P>
        The two dates at the top of this page mean different things.{" "}
        <strong>Effective date</strong> is when this version takes effect: on
        the day it is published, and after the 30-day notice for accounts that
        already existed.{" "}
        <strong>Last updated</strong> is when its text was last revised. Where a
        revision is a material change, it takes effect for account holders only
        after the 30-day notice described above; where it is not, the revised
        text is simply the current policy from the day it is published here. We
        do not apply a revision retroactively to information already collected
        under an earlier version. If you agree to a new version early, for a new
        subscription or because you join a studio, it covers only the information we collect
        from then on for that subscription or that membership.
      </P>

      <H2 id="contact">14. Contact</H2>
      <P>
        <strong>Privacy questions:</strong>{" "}
        <a className="underline" href="mailto:privacy@hone.care">
          privacy@hone.care
        </a>
      </P>
      <P>
        <strong>Operator:</strong> Hone Care, Inc., a Delaware corporation
      </P>
      <P>
        <strong>Filing a complaint:</strong> Office of the Privacy Commissioner
        of Canada, 30 Victoria Street, Gatineau QC K1A 1H3,{" "}
        <a
          className="underline"
          href="https://www.priv.gc.ca"
          target="_blank"
          rel="noreferrer"
        >
          https://www.priv.gc.ca
        </a>
      </P>
    </PolicyLayout>
  );
}
