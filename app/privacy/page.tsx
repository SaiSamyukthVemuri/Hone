import type { Metadata } from "next";
import {
  H2,
  H3,
  P,
  UL,
  PolicyLayout,
} from "@/app/_components/PolicyLayout";
import { PUBLIC_SMS_STOP_SCOPE } from "@/lib/sms/appointment-sms-copy";

export const metadata: Metadata = {
  title: { absolute: "Privacy Policy | Hone" },
  description:
    "How Hone collects, uses, stores, shares, and protects personal information.",
};

// ===========================================================================
// POLICY DATES
// ===========================================================================
//
// EFFECTIVE_DATE is the date this policy took effect. It is DELIBERATELY
// UNCHANGED by the WAIT-02B Stage B1 revision below, and no new one is invented
// here, because section 13 makes the date a decision this repository cannot
// make on its own: a MATERIAL change is communicated by email to ACCOUNT
// HOLDERS at least 30 days before it takes effect.
//
// Two inputs to that rule are operator/legal calls:
//
//   1. whether adding prospective-client coverage is "material" FOR AN ACCOUNT
//      HOLDER. It changes nothing about how an account holder's own data, or an
//      existing client's data, is collected, used, shared or retained; it
//      describes a category of person the notice previously failed to name at
//      all. Whether that clears section 13's bar is a legal reading.
//   2. the date the section 13 notice email is actually sent, which fixes
//      "notice + 30 days" and cannot be known from the repository.
//
// If the operator determines the revision IS material, EFFECTIVE_DATE becomes
// that notice date + 30 days and THIS CONSTANT IS THE ONE PLACE THAT CHANGES.
//
// This is not a blocker on publishing the text. A prospective client is
// governed by the notice as published when they submit, and the durable
// waitlist is activated per studio by a separate operator action against the
// server-only allowlist in lib/booking/new-client-waitlist.ts, which ships
// naming no studio. (The variable is named there and in the deploy-time guard,
// not here: a closed list of files may name it, so that a config-capable file
// acquiring it is always a visible diff.)
const EFFECTIVE_DATE = "May 22, 2026";

// When the text below was last revised. A fact about this file, not a legal
// determination.
const LAST_UPDATED = "November 22, 2026";

export default function PrivacyPolicyPage() {
  return (
    <PolicyLayout
      title="Hone Privacy Policy"
      effectiveDate={EFFECTIVE_DATE}
      lastUpdated={LAST_UPDATED}
    >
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
      <P>
        A formal mailing address will be provided here once our registered
        business address is established. In the interim, written correspondence
        may be sent to privacy@hone.care and we will provide a mailing address
        for service of legal documents upon request.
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
          through its public Hone booking page before becoming a client at all
          &mdash; in particular by joining a studio&rsquo;s new-client waitlist.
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
        <li>Login credentials (passwords are hashed, never stored in plaintext)</li>
        <li>Studio name, business address, business contact info</li>
        <li>Billing information (processed by our payment processor, not stored by Hone)</li>
      </UL>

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
        in, <strong>you</strong> give us the information &mdash; no practitioner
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
          We apply strict access controls so this information is only visible
          to authorized practitioners within the client&rsquo;s studio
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
        <li>Improve the service through aggregate, anonymized analysis</li>
      </UL>
      <P>
        <strong>We do not:</strong>
      </P>
      <UL>
        <li>Sell personal information to third parties</li>
        <li>Use client health information for advertising</li>
        <li>Train machine learning models on practitioner or client data</li>
        <li>
          Access practitioner data except as needed for support (with
          permission) or required by law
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
        only to people who agreed: either by answering Yes on the studio&rsquo;s
        waitlist form, or by telling the studio they agree, which the studio
        then records in Hone for that studio&rsquo;s waitlist only. Your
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
          <strong>Help and opting out:</strong> reply <strong>HELP</strong> and
          the studio&rsquo;s number answers with the studio&rsquo;s name and where
          to get help, or email Hone support at support@hone.care. Reply <strong>STOP</strong> at any
          time to opt out. {PUBLIC_SMS_STOP_SCOPE} Email may still be used for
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
          to turn on, and its texts leave from the studio&rsquo;s own approved
          number, which Hone operates for it; Hone&rsquo;s software handles
          your reply. A studio without an approved number sends no texts.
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
          provider, to deliver the texts, and a studio&rsquo;s texting number
          is registered with US carriers through The Campaign Registry. We do not sell your mobile number or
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
        reliability, and the technical features needed to operate Hone. We are
        evaluating Canadian data residency options for future deployments.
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
        <strong>With service providers</strong> who help us operate Hone, under
        contract:
      </P>
      <UL>
        <li>Supabase (database and authentication)</li>
        <li>Vercel (web hosting)</li>
        <li>Resend (transactional email delivery)</li>
        <li>Twilio (SMS delivery, when enabled by practitioner)</li>
        <li>The Campaign Registry (registration of a studio&rsquo;s texting number with US carriers, when enabled by practitioner)</li>
        <li>Stripe (payment processing, when enabled by practitioner)</li>
        <li>Anthropic (AI-assisted features, when enabled, with data minimization)</li>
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
        record, for each request, which handling was in force when it was made
        &mdash; so for an earlier request we may not be able to establish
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
        practices &mdash; but we cannot tell you that such a copy exists.
      </P>
      <P>
        <strong>What we tell you when that attempt does not clearly succeed</strong>{" "}
        depends on what we actually know. If we know the request was not sent
        &mdash; for example because there is no studio email address available,
        or because the send cannot be started or is refused &mdash; we tell you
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
        <li>Authentication (keeping you signed in)</li>
        <li>Session management</li>
        <li>Security (preventing cross-site request forgery)</li>
      </UL>
      <P>
        Hone does not enable advertising or behavioral tracking by default, and
        Hone itself does not use third-party advertising cookies to target you
        across the web.
      </P>

      <H3 id="studio-marketing-integrations">
        7.1 Optional studio-enabled marketing and analytics integrations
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
        you, contact the studio &mdash; it is the controller of your request and
        can remove you. You may also write to{" "}
        <strong>privacy@hone.care</strong>, and we will assist. Where we hold a
        waitlist entry for you we can find it and act on it. Where we kept none,
        there is nothing on our side to look up, and we may not be able to tell
        you afterwards which handling applied or whether the message reached the
        studio. You do not need
        an account with us to make either request.
      </P>

      <H2 id="data-retention">9. Data retention</H2>
      <P>We retain personal information for as long as:</P>
      <UL>
        <li>The practitioner&rsquo;s account is active</li>
        <li>Necessary to provide the service</li>
        <li>
          Required by legal or regulatory obligations (typically up to 7 years
          for billing records)
        </li>
      </UL>
      <P>
        When a practitioner closes their account, their data is retained so the
        account can be recovered and so we can meet our legal and
        record-keeping obligations. Practitioners may request deletion in
        writing at <strong>privacy@hone.care</strong>. We review
        permanent-deletion requests and respond based on what can be deleted,
        subject to applicable legal and professional record-retention
        requirements.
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
        We do not currently operate an automatic timed purge that permanently
        erases archived records or expires backup copies on a fixed schedule.
        Requests for permanent deletion are handled case by case through the
        process above, or through your practitioner where they are the
        controller of the record.
      </P>
      {/* HON-93: the paragraphs below are the Privacy lane's reviewed wording (4a, retention wording A, removal wording B, 4b).
          Never add a fixed retention period, an automatic purge or an automatic deletion claim: the code has none (0410's ledger is
          append-only with no expiry). HON-93 (6 Dec 2026): rewritten for per-studio senders to match
          tests/lib/sms/stop-scope-behaviours.test.ts; PROPOSED until Privacy re-reviews it. */}
      <P>
        <strong>Text-message opt-outs.</strong> When you reply STOP to a text
        from a studio that uses Hone, or send a clear request such as &ldquo;stop texting
        me&rdquo;, we keep a short record so that we keep honouring it: your
        phone number, the studio number you replied to (when we can tell which),
        whether you sent STOP or START, the time, and the text provider&rsquo;s
        message ID. We do not keep the words of your reply. This record is not
        held in any one studio&rsquo;s or client&rsquo;s file. It stays when a
        studio archives or deletes a client record, when a client record is
        erased, and when a studio closes, because it is what stops texts to
        you again: appointment texts from that studio&rsquo;s number, and
        waitlist texts from every studio, including if your number is later
        added to a new client or waitlist record. Replying START to the same
        studio number lifts the block for appointment texts from that number
        you have already agreed to receive; it does not turn waitlist texts
        back on, it does not delete the record, and it does not give consent
        you did not give. Waitlist invitations then come by email; see{" "}
        <strong>Turning waitlist texts back on</strong> below.
      </P>
      {/* HON-93 / 0428, Privacy addendum F.2: what a waitlist re-consent keeps. Pinned by tests/lib/sms/public-sms-reply-copy.test.ts.
          The wording of the re-consent itself is a placeholder pending copy approval (lib/waitlist/sms-reconsent-copy.ts). */}
      <P>
        <strong>Turning waitlist texts back on.</strong> If a studio&rsquo;s
        waitlist email could not be texted to you because of an earlier
        opt-out, it may include a link to turn that studio&rsquo;s waitlist
        texts back on. We text a 6-digit code to the number on your waitlist
        entry only when you ask for one on that page. Nothing changes until
        you tick the box and enter the code. When you do, we keep a record of
        your agreement: a keyed fingerprint of your number (never the number
        itself), the exact wording you agreed to, the time, and the studio.
        Each code request is recorded with the same fingerprint, so we can
        limit how often codes are sent. These records are deleted with your
        waitlist entry. Hone keeps the opt-out record itself, as described
        above; a re-consent does not change or delete it. They turn texts back
        on only for that studio&rsquo;s waitlist, never for appointment texts.
        An opt-out sent to Hone&rsquo;s own number, or one a studio recorded
        for you, cannot be lifted this way.
      </P>
      <P>
        We keep this record for as long as Hone sends text messages and do not
        set a fixed deletion date.
      </P>
      {/* HON-93, Privacy addendum A: criteria only, never a period. */}
      <P>
        Twilio and The Campaign Registry keep the registration details of a
        studio&rsquo;s texting program, such as the studio&rsquo;s business
        details and sample messages, under their own privacy policies, and
        Hone cannot promise to delete them there. See{" "}
        <a className="underline" href="https://www.twilio.com/en-us/legal/privacy">
          Twilio&rsquo;s privacy policy
        </a>{" "}
        and{" "}
        <a className="underline" href="https://www.campaignregistry.com/privacy-policy/">
          The Campaign Registry&rsquo;s privacy policy
        </a>
        .
      </P>
      {/* HON-93, Sam's decision (5 Dec 2026): removal requests, Privacy's wording B, then the data-minimisation sentence Sam asked for.
          Privacy approves the final text and reviews whether every field named in the paragraph above is needed; a field it finds
          unneeded is dropped from this wording and raised as a code follow-up. */}
      <P>
        Because this record is what keeps us from texting you again, we keep it
        even when you ask us to delete your information. You can still email
        privacy@hone.care with questions about it. We keep only what we need to
        honour your opt-out.
      </P>
      <P>
        <strong>Text-message consent.</strong> If you agree to appointment
        texts on a booking form, or on a consent page the studio sent you by
        email, we keep a record of your agreement for that
        studio: your phone number, which texts you agreed to, the exact wording
        you saw and its version, and the time. It is kept with the client
        record, so it is archived with it and removed if that record is
        permanently deleted. A log entry for each STOP we act on is kept in the
        studio&rsquo;s activity log, showing the time and a partly hidden form
        of your number.
      </P>
      <P>
        A <strong>stored new-client waitlist entry</strong> &mdash; one held for
        a studio whose waitlist is kept with us, as section 6 describes &mdash;
        is kept for as long as the studio keeps it. When a studio removes
        someone from its waitlist, the entry is marked as removed and retained
        as a record that the request was made and acted on, rather than erased
        &mdash; the same archiving distinction described above. We do not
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
        studio to remove you &mdash; and we will not claim to delete a record we
        never held.
      </P>
      <P>
        Deletion can also be constrained by law and by professional
        record-retention obligations. Electrolysis and laser treatment records
        are clinical records, and practitioners are frequently required to
        retain them for a minimum period. Where such an obligation applies, we
        will retain the data for as long as it requires and delete it
        afterwards.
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
          Authentication via Supabase Auth using Google OAuth and email magic
          links. Hone does not collect or store account passwords directly.
        </li>
        <li>We review security-sensitive changes before deployment</li>
      </UL>
      <P>
        No system is completely secure. If we become aware of a security breach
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
        <strong>Effective date</strong> is when this policy took effect.{" "}
        <strong>Last updated</strong> is when its text was last revised. Where a
        revision is a material change, it takes effect for account holders only
        after the 30-day notice described above; where it is not, the revised
        text is simply the current policy from the day it is published here. We
        do not apply a revision retroactively to information already collected
        under an earlier version.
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
