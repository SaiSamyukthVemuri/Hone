import Link from "next/link";
import type { Metadata } from "next";
import {
  H2,
  H3,
  P,
  UL,
  PolicyLayout,
} from "@/app/_components/PolicyLayout";

import { PolicyVersionNote } from "@/app/_components/PolicyVersionNote";
import { policyDates } from "@/lib/legal/policy-dates";

export const dynamic = "error";

export const metadata: Metadata = {
  title: { absolute: "Terms of Service | Hone" },
  description:
    "The terms for using Hone, electrolysis practice software, including the data processing agreement, acceptable use and limitation of liability.",
};

export default function TermsOfServicePage() {
  return (
    <PolicyLayout
      title={policyDates().draft ? "Draft: Hone Terms of Service" : "Hone Terms of Service"}
      effectiveDate={policyDates().effective}
      lastUpdated={policyDates().published}
    >
      <PolicyVersionNote name="Terms" />

      <H2 id="acceptance">1. Acceptance of these terms</H2>
      <P>
        These Terms of Service (&ldquo;Terms&rdquo;) are the commercial subscription
        terms of Hone Care, Inc. They govern your use of Hone, a software service for
        electrolysis, laser and IPL hair removal, and skincare practitioners.
      </P>
      <P>
        By creating an account, accessing, or using Hone, you agree to be
        bound by these Terms. If you do not agree, do not use Hone. The note at the
        top of this page says from which day this version applies to an account that
        already existed.
      </P>
      <P>
        Hone is operated by <strong>Hone Care, Inc.</strong>, a Delaware corporation.
        References in these Terms to &ldquo;we,&rdquo; &ldquo;us,&rdquo; and
        &ldquo;our&rdquo; refer to this operator.
      </P>

      <H2 id="the-service">2. The Service</H2>
      <P>
        Hone Care, Inc. provides business management software for electrolysis studios,
        laser and IPL hair removal studios and other supported professional practices, including scheduling,
        client management, charting, communications and payment-related
        functionality.
      </P>
      <P>
        The subscribing business is responsible for its professional services, staff,
        client relationships and authorized use of the software.
      </P>
      <P>Hone provides software tools for practitioners to:</P>
      <UL>
        <li>Manage client records and contact information</li>
        <li>Schedule appointments and accept online bookings</li>
        <li>Record electrolysis, laser and IPL hair removal sessions</li>
        <li>Send appointment confirmations and reminders</li>
        <li>Track treatment plans and progress</li>
        <li>Process payments (when integrated with a payment processor)</li>
        <li>Other related practice management functions</li>
      </UL>
      <P>
        Hone has one chart for electrolysis and one for laser. IPL hair removal is
        recorded on the laser chart. That chart holds the zone, the treatment number, the
        fluence, the pulse width, the spot size and your notes.
      </P>
      <P>
        Hone is provided as a software-as-a-service. Features may be added,
        modified, or removed over time.
      </P>

      <H3 id="appointment-text-messages">Appointment text messages</H3>
      <P>
        Hone may provide appointment-related messaging through third-party
        communications providers. Availability depends on location, number
        availability, verification, carrier requirements and applicable approvals.
        Message delivery cannot be guaranteed.
      </P>
      <P>
        Studios must obtain and maintain appropriate client consent, honour opt-outs
        and use messaging only for permitted purposes. Hone may restrict messaging
        where necessary to address abuse, compliance requirements or provider
        restrictions.
      </P>
      <P>
        Text messages are offered only where they are available for the studio. A
        studio without them reaches its clients by email. Where they are available, a
        studio in Canada texts from a shared Canadian number that Hone operates and that
        several studios use. Every text names the studio it is from. A STOP to that number
        can also stop the texts of the other studios on it, as the{" "}
        <a className="underline" href="/sms-terms">
          SMS Terms
        </a>{" "}
        describe. A studio in the United States texts from a
        toll-free number of its own.
      </P>
      <P>
        The studio is the sender of its appointment and waitlist texts, and Hone sends them
        on its behalf. By agreeing to
        these Terms for a studio, its owner agrees to the{" "}
        <a className="underline" href="/sms-terms">
          SMS Terms
        </a>
        , and that the studio texts only clients who agreed to it, and never for marketing.
        Where text messages are available for a studio, Hone may switch on booking
        confirmations and reminders by text for it. The owner can switch them off in
        Settings. Hone may limit, pause or stop a studio&rsquo;s texts.
      </P>
      <P>
        Where a studio gets a toll-free number of its own, Hone operates it for the
        studio. Our texting provider, Twilio, and the phone carriers must approve that
        number before the first text. The owner completes the checks they require and
        gives true and complete details about the business. An approval can take longer
        than expected or be refused, so we do not promise a studio text messages, a
        number or a day on which texts start. No texts leave from that number before it is
        approved. Email reminders continue where the
        studio has them turned on.
      </P>
      <P>
        Limits apply to how many texts a studio can send from a toll-free number of its
        own, and we may change them. When a studio reaches a limit, its texts stop until
        the limit allows more, and email continues.
      </P>
      <P>
        A studio that already texts from a number set up earlier, or from
        Hone&rsquo;s shared notification number, keeps that arrangement. These
        Terms do not change its number.
      </P>
      <P>
        Where a studio has turned this on and a client has opted in, for example on the
        studio&rsquo;s booking page, the studio sends that client appointment
        confirmations and reminders by text message, using Hone, from the
        studio&rsquo;s own approved number, or from Hone&rsquo;s shared notification number for some
        studios in Canada; each text names the studio. Usually this is up to 3 messages per booking (a confirmation
        and two reminders); a rescheduled booking starts again, and the
        number depends on a person&rsquo;s appointments and waitlist activity. Message and data rates
        may apply. Reply HELP for help (or email support@hone.care).{" "}
        Reply STOP at any time to opt out. The{" "}
        <a className="underline" href="/sms-terms">
          SMS Terms
        </a>{" "}
        say which texts a STOP stops. Email may still be used
        for appointment messages.
      </P>
      <P>
        Consent is not a condition of booking. Hone does not use these texts
        for marketing, and does not sell or share mobile numbers or text-message
        consent for marketing. See the{" "}
        <Link className="underline" href="/privacy#appointment-text-messages">
          Privacy Policy
        </Link>
        . Appointment texts go only to clients who opted in, for example on that
        studio&rsquo;s booking form, and cover that client&rsquo;s appointments at that
        studio, including ones the studio books for them. Waitlist texts are
        sent only to people who agreed to them. See the{" "}
        <a className="underline" href="/sms-terms">
          SMS Terms
        </a>
        . A studio that uses text messages must only text people who have
        opted in.
      </P>

      <H2 id="eligibility">3. Eligibility</H2>
      <P>You must:</P>
      <UL>
        <li>Be at least 18 years old</li>
        <li>
          Be a licensed or qualified practitioner of electrolysis, laser or IPL hair
          removal, skincare, or related services, OR an employee of such a practitioner
        </li>
        <li>
          Use Hone only for lawful purposes in jurisdictions where you are
          authorized to provide your services
        </li>
        <li>Provide accurate registration information and keep it current</li>
      </UL>
      <P>
        You are responsible for ensuring you have the right to collect, store,
        and process any personal information you enter into Hone about your
        clients.
      </P>

      <H2 id="your-account">4. Your account</H2>
      <P>You are responsible for:</P>
      <UL>
        <li>Maintaining the confidentiality of your login credentials</li>
        <li>All activity that occurs under your account</li>
        <li>
          Notifying us immediately of any unauthorized access
          (privacy@hone.care)
        </li>
      </UL>
      <H2 id="acceptable-use">5. Acceptable use</H2>
      <P>You may not:</P>
      <UL>
        <li>Use Hone for any illegal purpose</li>
        <li>
          Violate any applicable laws or regulations, including health
          information privacy laws
        </li>
        <li>Use Hone to harass, threaten, or harm any person</li>
        <li>
          Attempt to gain unauthorized access to Hone systems or other
          users&rsquo; accounts
        </li>
        <li>
          Reverse engineer, decompile, or attempt to extract Hone&rsquo;s
          source code
        </li>
        <li>
          Use Hone to send spam, unsolicited marketing, or any communication
          that violates anti-spam laws
        </li>
        <li>
          Scrape, crawl, or harvest data from Hone except as permitted by your
          subscription
        </li>
        <li>
          Resell, sublicense, or redistribute Hone access without our written
          permission
        </li>
        <li>Upload viruses, malware, or other harmful code</li>
        <li>
          Use Hone for protected health information where HIPAA requires a
          business associate agreement with us (section 6)
        </li>
      </UL>
      <P>
        We may suspend or terminate accounts that violate these rules, as section{" "}
        <a href="#termination" className="underline">
          9
        </a>{" "}
        describes.
      </P>

      <H2 id="your-data-and-content">6. Your data and content</H2>
      <P>
        You retain ownership of all content and data you enter into Hone,
        including client records, treatment notes, and photos (&ldquo;Your
        Data&rdquo;). Studios retain their rights in the information they provide.
      </P>
      <P>
        Hone processes information as necessary to operate, secure, support and
        maintain the service, subject to the applicable Privacy Policy and data
        processing terms.
      </P>
      <P>
        You grant us a limited license to process Your Data solely to:
      </P>
      <UL>
        <li>Provide and improve the Hone service to you</li>
        <li>
          Send notifications you have configured (e.g., appointment reminders
          to your clients)
        </li>
        <li>Comply with legal obligations</li>
      </UL>
      <P>
        We do not use Your Data to train machine learning models or for any
        purpose unrelated to operating Hone.
      </P>
      <P>You are responsible for:</P>
      <UL>
        <li>The legality of collecting and storing Your Data</li>
        <li>Obtaining required consents from your clients</li>
        <li>Providing your clients with appropriate privacy notices</li>
        <li>Responding to your clients&rsquo; requests regarding their information</li>
        <li>
          Keeping complete treatment records, including those for laser and IPL hair
          removal, for as long as the law and your professional rules require
        </li>
      </UL>
      <P>
        Studios are responsible for obtaining required permissions and determining
        whether the service is appropriate for their legal and professional
        obligations.
      </P>
      <P>
        <strong>Protected health information.</strong> Hone does not claim HIPAA compliance, and we do not
        sign business associate agreements. You must not use Hone to create, receive,
        store or send protected health information where HIPAA requires a business
        associate agreement with us. This applies until we offer such an agreement and
        have signed one with you. A studio in the United States must decide whether HIPAA
        applies to it before it puts health information in Hone.
      </P>

      <H2 id="dpa">7. Data Processing Agreement</H2>
      <P>
        This Section 7 forms a Data Processing Agreement (&ldquo;DPA&rdquo;)
        that applies when you (the &ldquo;Controller&rdquo;) use Hone (the
        &ldquo;Processor&rdquo;) to process personal information about your
        clients (&ldquo;Client Data&rdquo;).
      </P>

      <H3 id="dpa-scope">7.1 Scope</H3>
      <P>
        We process Client Data only on your documented instructions, which
        include these Terms, your account configuration, and any specific
        written instructions you provide.
      </P>

      <H3 id="dpa-confidentiality">7.2 Confidentiality</H3>
      <P>
        We treat Client Data as confidential. We give access to it only to people who
        need it to operate, secure or support Hone.
      </P>

      <H3 id="dpa-security">7.3 Security</H3>
      <P>
        We implement appropriate technical and organizational measures to
        protect Client Data, including:
      </P>
      <UL>
        <li>TLS encryption in transit</li>
        <li>Row-level security to isolate each studio&rsquo;s data</li>
        <li>Access controls, and a record of important changes</li>
        <li>We review security-sensitive changes before deployment</li>
      </UL>

      <H3 id="dpa-subprocessors">7.4 Sub-processors</H3>
      <P>We use the following sub-processors to provide Hone:</P>
      <UL>
        <li>Supabase (database and authentication, AWS US-East-1)</li>
        <li>Vercel (web hosting and, if you accept analytics, statistics on visits to
          our public website and its speed)</li>
        <li>Resend (transactional email)</li>
        <li>Twilio (SMS, when enabled)</li>
        <li>Stripe (payment processing, when enabled)</li>
        <li>
          Google (sign-in, for a person who chooses it, the calendar connection, when
          a practitioner turns it on: the time of an appointment, without client details,
          and the email that people send to our own hone.care addresses)
        </li>
        <li>
          PostHog (statistics on how Hone is used, if you accept analytics, without client names, contact
          details or records)
        </li>
        <li>
          Sentry (error and performance reports, after automatic filters for
          personal information)
        </li>
        <li>
          Upstash (limits against abuse, and keeping background jobs such as reminders
          in step, with a hashed IP or email address, internal reference numbers, the
          start time of an appointment and the name in a studio&rsquo;s booking link)
        </li>
        <li>
          Anthropic (AI tools that our own team uses to build and support Hone; they
          are not part of the product and are not meant to receive client records)
        </li>
      </UL>
      <P>
        We will notify account holders by email at least 30 days before adding
        or replacing a sub-processor that processes Client Data.
      </P>

      <H3 id="dpa-data-subject-requests">7.5 Data subject requests</H3>
      <P>
        If a client of yours contacts us directly with a request to access,
        correct, or delete their information, we will direct them to you (as
        the data controller) and assist you in responding.
      </P>

      <H3 id="dpa-breach-notification">7.6 Breach notification</H3>
      <P>
        We will notify you without undue delay, and in any event within 72
        hours, of any confirmed security incident affecting Client Data.
      </P>

      <H3 id="dpa-return-or-deletion">7.7 Return or deletion</H3>
      <P>
        Section{" "}
        <a href="#data-export" className="underline">
          16
        </a>{" "}
        says how to get a copy of Your Data before and after your account is
        closed. Closing an account, giving the copy and deleting data are done by hand after a
        request. Client Data is then archived and removed from everyday use. We
        do not currently operate an automatic timed purge of Client Data. We
        review permanent-deletion requests sent to{" "}
        <strong>privacy@hone.care</strong> by hand and respond based on what can be deleted, subject to applicable
        legal and professional record-retention requirements. Section 9 of the{" "}
        <Link href="/privacy#data-retention" className="underline">
          Privacy Policy
        </Link>{" "}
        describes the same process.
      </P>

      <H3 id="dpa-audit">7.8 Audit</H3>
      <P>
        You may request a summary of our security practices and sub-processors
        at any time by emailing privacy@hone.care.
      </P>

      <H3 id="dpa-studio-marketing">
        7.9 Studio-controlled marketing and analytics providers
      </H3>
      <P>
        Hone may provide integration tools that let a studio enable an optional
        marketing or analytics provider. Today the only one a studio can connect is
        Meta. Enabling a provider is studio-controlled. Where a studio enables one, and subject to applicable
        consent and configuration:
      </P>
      <UL>
        <li>
          You are responsible for choosing and configuring your providers, and
          for your own ad accounts, pixels, datasets, provider settings, consent
          banners, and privacy disclosures on your own website.
        </li>
        <li>
          The provider account, dataset, pixel, and tokens belong to you, not to
          Hone, unless we state otherwise.
        </li>
        <li>
          Hone does not mix conversion data across studios, and does not use one
          studio&rsquo;s tracking data for another studio&rsquo;s advertising.
        </li>
        <li>
          Any marketing tracking Hone may conduct for its own website is
          separate from studio-owned tracking.
        </li>
        <li>
          Hone sends only minimal conversion data to such a provider. Section 7.2 of the{" "}
          <Link href="/privacy#studio-marketing-integrations" className="underline">
            Privacy Policy
          </Link>{" "}
          lists it. Hone does not send clinical information, intake answers,
          treatment or appointment notes, photos, body areas, or the type of treatment or
          service.
        </li>
      </UL>

      <H3 id="dpa-international">7.10 International processing</H3>
      <P>
        Client Data is stored and processed in the United States, including for
        studios in Canada. Section 5 of the{" "}
        <Link href="/privacy#where-we-store-data" className="underline">
          Privacy Policy
        </Link>{" "}
        says where.
      </P>

      <H2 id="payment-and-billing">8. Payment and billing</H2>
      <H3 id="subscription-plans">8.1 Subscription plans</H3>
      <P>
        Hone offers monthly subscriptions. Current standard pricing is US$49 per
        month for Solo and US$99 per month for Studio, unless a different written
        arrangement applies.
      </P>
      <P>
        Prices are stated in US dollars and exclude applicable taxes.
      </P>
      <P>
        Your selected plan, price, applicable taxes, amount due and renewal
        information are displayed before purchase.
      </P>
      <P>
        Creating an account, accepting an invitation, or using complimentary access
        or a trial does not by itself start a paid subscription.
      </P>
      <P>
        You can change your plan in Settings, Subscription. Access and seat
        limits change immediately. The new price applies at your next renewal.
        There is no immediate charge or credit. Moving to Solo ends access for
        your other team members and cancels pending invitations. Your records
        stay.
      </P>

      <H3 id="automatic-renewal">8.2 Automatic renewal</H3>
      <P>
        By purchasing a subscription, you authorize Hone Care, Inc., through its
        payment processor, to charge your selected payment method for the amount
        displayed at checkout and automatically each month thereafter until cancelled.
      </P>
      <P>
        Renewals are charged at the agreed subscription price plus applicable taxes.
      </P>
      <P>
        If a renewal payment fails, we will email you and your studio keeps full
        access for seven days. After that, new bookings and new charts pause
        until the balance is paid. During the pause, you can still view and edit
        your records, use the data export in Settings, manage billing, and chart
        visits that were booked before the pause. If the payment still cannot be
        collected after several tries, your subscription may be cancelled. You
        can restart it in Settings, Subscription. Paying an old invoice does not
        restart it.
      </P>

      <H3 id="cancellation">8.3 Cancellation</H3>
      <P>
        You may cancel your subscription before the next renewal through your
        subscription settings. You find them in Settings, Subscription. If those
        settings are unavailable, contact hello@hone.care from the registered owner&rsquo;s email
        before renewal.
      </P>
      <P>
        Cancellation prevents future subscription renewals. Access ordinarily
        continues through the paid subscription period. After that, new bookings and
        new charts stop. You can still view and edit your records, use the data export
        in Settings, and chart visits that were booked before then. You can restart
        your subscription in Settings, Subscription. Cancelling does not close your
        account (see section{" "}
        <a href="#termination" className="underline">
        9
        </a>
        ).
      </P>

      <H3 id="refunds">8.4 Refunds</H3>
      <P>
        Except where required by applicable law or expressly agreed by Hone,
        subscription fees for a commenced billing period are non-refundable.
      </P>
      <P>
        If we end this agreement without a breach by you, we will refund the unused
        part of the subscription period you have paid for. The same applies if you end
        this agreement because of our unresolved material breach, or under section 14.
      </P>
      <P>
        Duplicate charges and confirmed billing errors will be corrected.
      </P>
      <P>
        Nothing in these Terms limits mandatory legal rights.
      </P>

      <H3 id="taxes">8.5 Taxes</H3>
      <P>
        Subscription prices exclude applicable sales taxes, GST, HST and other
        applicable transaction taxes. Hone calculates and collects applicable taxes
        where required and displays them separately.
      </P>
      <P>
        You are responsible for providing accurate billing and tax information. The
        amount of tax depends on your billing address. If we start collecting tax on a
        subscription you already have, we will email you before the first charge that
        includes it. After that, the tax may change if tax rates, tax rules or your
        billing address change. A change in tax is not a price increase.
      </P>
      <P>
        Taxes applicable to services you sell to your own clients remain your
        responsibility.
      </P>

      <H3 id="payment-processing">8.6 Payment processing and platform fees</H3>
      <P>
        Studios may connect supported payment accounts to process client payments
        through Hone. Card payments through Hone need a separate setup and are not
        available to every studio.
      </P>
      <P>
        For eligible transactions, Hone charges the studio a platform fee of 0.5% of
        the amount successfully processed through Stripe using Hone. This fee is
        separate from Stripe&rsquo;s payment processing fees and Hone&rsquo;s
        subscription fees. It is the same in Canada and in the United States.
      </P>
      <P>
        The applicable platform fee is deducted from eligible payment proceeds where
        supported. Your studio pays the fee. We do not add it to your client&rsquo;s
        price.
      </P>
      <P>
        The fee is calculated on the whole card payment, including any tax on it, in
        the currency of the payment, and rounded to the nearest cent. For a card
        payment of $100.00 the fee is $0.50, for $200.00 it is $1.00 and for $1,000.00
        it is $5.00, before any tax on the fee itself. If a client pays one part by
        card through Hone and another part in a different way, the fee applies only to
        the card part.
      </P>
      <P>
        Cash, e-transfers and payments recorded outside supported Hone payment
        processing are excluded. So are your Hone subscription, cancellation and
        no-show fees, and failed or declined payments.
      </P>
      <P>
        Hone&rsquo;s platform fee is returned proportionally when an eligible payment
        is refunded, subject to the applicable payment arrangement. We also return the
        corresponding proportion when a payment dispute is resolved against your
        studio. Stripe&rsquo;s processing and dispute fees remain separate and are
        subject to Stripe&rsquo;s applicable terms.
      </P>
      <P>
        Any applicable taxes on Hone&rsquo;s platform fees will be identified
        separately. If we are required to collect tax on this fee, we will email you
        before we add it.
      </P>
      <P>
        The fee starts for your studio only after its owner has accepted it in Hone.
        Until Hone shows the owner the fee and asks for a yes, the owner cannot accept
        it and your studio does not pay it.
        If your studio has not yet taken a card payment through Hone, it starts when
        the owner accepts it. If your studio already takes card payments through Hone,
        it starts only when we also switch it on, after the notice below. Until the fee
        starts, we do not charge your studio this 0.5% platform fee. Any other fees separately agreed with us remain
        unchanged. Continuing to take card payments is not acceptance.
      </P>
      <P>
        We may waive or modify the platform fee under a separate written agreement
        with your studio. Where such an agreement exists, its terms apply. A studio
        that is exempt neither accepts nor pays the fee, and can still take card
        payments. For every other studio:
      </P>
      <UL>
        <li>
          If your studio already takes card payments through Hone, we also
          email the owner separately at least 30 days before the fee starts.
        </li>
        <li>
          If your studio has not yet taken a card payment through Hone, we
          show the owner the fee before it can start. The owner must expressly
          accept it before the first payment it applies to.
        </li>
      </UL>
      <P>
        Accepting the fee does not change any other part of an existing arrangement
        with us.
      </P>
      <P>
        Studios remain responsible for their client transactions, refund policies,
        charge authorizations and disputes.
      </P>

      <H3 id="complimentary-and-promotional">8.7 Complimentary and promotional arrangements</H3>
      <P>
        Complimentary, promotional, grandfathered and separately negotiated
        arrangements are governed by their agreed terms. A complimentary studio will
        not be converted to a paid subscription without express agreement.
      </P>
      <P>
        We may offer complimentary access, trials, introductory pricing,
        discounts, individually agreed subscription prices or subscriptions
        that begin on a later date. Before you accept an offer, we will
        explain in writing what you pay immediately, how long the offer
        lasts, when your first recurring payment is due, the recurring price
        afterwards, the currency, any applicable taxes and how to cancel. An
        offer becomes a paid subscription only if you expressly agree to the
        recurring charges when you accept the offer or agree to them
        separately later. If the offer ends without that agreement, we do
        not charge you. If the terms of an offer differ from this section,
        the offer terms you accepted apply to that offer.
      </P>
      <P>
        <strong>Existing studios and complimentary access.</strong>{" "}
        If your studio uses Hone under an existing agreement, a
        grandfathered arrangement or a complimentary access arrangement, it
        keeps the terms of that arrangement, including any fees already
        agreed with us. A studio that used Hone before{" "}
        {policyDates().draft ? null : <>{policyDates().published}, </>}
        the publication date of these Terms, without a written agreement
        and without agreed fees is treated as having a
        complimentary access arrangement. You do not have to take card payments
        through Hone or buy a subscription to keep using Hone under your present
        arrangement.
      </P>
      <P>
        Unless otherwise agreed in writing, we may end complimentary access
        by giving the studio owner at least 90 days&rsquo; advance written
        notice. We will explain when complimentary access ends and what
        subscription options are available. We will not automatically
        convert your studio to a paid subscription or charge you unless the
        studio owner expressly agrees to the applicable subscription and
        billing terms. Continuing to use Hone does not by itself mean that
        you agree to a paid subscription.
      </P>
      <P>
        When the notice period ends, your studio has the same access as
        after a paid subscription ends. New bookings and new charts stop.
        You can still view and edit your records, use the data export in
        Settings, and chart visits that were booked before then. We do not
        charge you, and your studio does not move to a paid plan by itself.
      </P>
      <P>
        <strong>This section is about what your studio pays Hone.</strong> Apart
        from the platform fee above, it
        is separate from the payments your studio takes from its own clients
        through Stripe, which are governed by your own Stripe agreement and by
        the policies you set for your clients. Nothing in this section changes
        what your clients pay, or the refund and fee policies you set for them.
      </P>

      <H2 id="termination">9. Termination</H2>
      <P>
        These are different things:
      </P>
      <UL>
        <li>
          <strong>Cancelling a subscription</strong>{" "}
          stops future renewals. It does not close your account or delete
          your records (see section{" "}
          <a href="#payment-and-billing" className="underline">
            8
          </a>
          ).
        </li>
        <li>
          <strong>A pause</strong>{" "}
          means that new bookings and new charts stop under section{" "}
          <a href="#payment-and-billing" className="underline">
            8
          </a>
          , for example after a failed renewal payment. Your account is not
          suspended or closed. You can still sign in, view and edit your
          records, and use the data export in Settings.
        </li>
        <li>
          <strong>Ending complimentary access</strong>{" "}
          follows the notice rule in section{" "}
          <a href="#payment-and-billing" className="underline">
            8
          </a>
          .
        </li>
        <li>
          <strong>Suspending your account</strong>{" "}
          means that we stop your access to Hone for one of the reasons
          below.
        </li>
        <li>
          <strong>Closing your account</strong>{" "}
          (termination) ends your studio&rsquo;s access to Hone. It does not
          by itself delete your records (see section{" "}
          <a href="#data-export" className="underline">
            16
          </a>
          ).
        </li>
      </UL>
      <P>
        Only the studio&rsquo;s owner, or a representative with proper
        authority, can ask us to close a studio&rsquo;s account or to send a
        copy of its records after it is closed. Email privacy@hone.care at
        any time. We confirm the request before we close the account. As
        part of closing it, we cancel any active Hone subscription so that
        it does not renew.
      </P>
      <P>
        Either party may end this agreement for a material breach that remains
        unresolved 14 days after written notice. Immediate action is permitted where
        necessary to prevent harm or comply with law.
      </P>
      <P>We may suspend or terminate your account if:</P>
      <UL>
        <li>
          You materially breach these Terms and the breach remains unresolved 14 days
          after our written notice
        </li>
        <li>
          You fail to pay fees you owe us, including subscription fees (see
          section{" "}
          <a href="#payment-and-billing" className="underline">
            8
          </a>
          ), and they remain unpaid 14 days after we warned you by email
        </li>
        <li>Required by law</li>
        <li>
          We discontinue the service. We will give you at least 90 days&rsquo; notice
          and refund the unused part of the subscription period you have paid for
        </li>
      </UL>
      <P>
        The seven days after a failed renewal payment stay as section 8.2 describes them.
        The pause of new bookings and new charts after those seven days, and the
        cancellation of a subscription whose renewal cannot be collected, do not suspend
        or close your account and do not wait for the 14 days.
      </P>
      <P>
        Hone may suspend affected functionality where reasonably necessary to address
        security risks, unlawful activity, payment failure, abuse or material
        violations of these Terms, subject to applicable law and agreed protections.
      </P>
      <P>
        If your account is closed, by you or by us, section{" "}
        <a href="#data-export" className="underline">
          16
        </a>{" "}
        says how to get a copy of Your Data.
      </P>

      <H2 id="disclaimers">10. Disclaimers</H2>
      <P>
        Hone is provided <strong>&ldquo;AS IS&rdquo; and &ldquo;AS AVAILABLE&rdquo;</strong> without
        warranties of any kind, whether express or implied.
      </P>
      <P>We do not warrant that:</P>
      <UL>
        <li>The service will be uninterrupted, error-free, or secure</li>
        <li>Any data will be free from loss or corruption</li>
        <li>The service will meet your specific requirements</li>
      </UL>
      <P>
        <strong>No service level agreement.</strong> We do not commit to any
        specific uptime, response time, or availability percentage. We aim to
        provide reliable service but make no binding commitments. Planned
        maintenance windows, third-party service disruptions (Supabase,
        Vercel, Resend, Twilio, Stripe, AWS), and unforeseen outages may
        interrupt service without notice. Such interruptions do not constitute
        a breach of these Terms.
      </P>
      <P>
        <strong>Clinical and professional disclaimer.</strong> Hone is a
        record-keeping and practice management tool.{" "}
        <strong>
          Hone does not provide medical advice, clinical guidance, or
          professional recommendations.
        </strong>{" "}
        Practitioners are solely responsible for:
      </P>
      <UL>
        <li>
          All clinical decisions, including treatment plans, settings, and
          contraindication assessments
        </li>
        <li>
          For laser and IPL hair removal, also the assessment of skin and hair type, test
          spots, eye protection, the choice of energy, pulse width and spot size, the
          safe operation and upkeep of the device, and any training, licence or
          supervision that the law requires. Hone does not check whether a setting is
          safe or suitable for a client
        </li>
        <li>
          Compliance with their professional licensing body&rsquo;s rules and
          regulations
        </li>
        <li>
          Verification of client allergies, medications, and health conditions
          before treatment
        </li>
        <li>
          The appropriateness, safety, and outcomes of any service they
          provide
        </li>
        <li>
          Maintaining their own clinical judgment independently of any
          information displayed in Hone
        </li>
      </UL>
      <P>
        Information displayed in Hone, including treatment time totals,
        treatment plan progress, automated reminders, and historical session
        data, is provided for record-keeping purposes only and is{" "}
        <strong>not a recommendation, diagnosis, or clinical guidance</strong>.
        Practitioners must independently verify all information and exercise
        their own professional judgment.
      </P>
      <P>
        <strong>Photography and image consent.</strong> Where practitioners
        upload photographs of clients (skin, treatment areas, before/after
        images), the practitioner is solely responsible for obtaining
        explicit, informed, written consent from the client for the capture,
        storage, and any future use of those images. Hone does not verify such
        consent and assumes none has been obtained for any purpose beyond
        internal record-keeping.
      </P>
      <P>
        Hone provides software tools and does not provide medical, clinical or
        professional advice. Studios remain responsible for treatment decisions,
        records, client consent and professional obligations.
      </P>
      <P>We do not provide legal advice either.</P>

      <H2 id="limitation-of-liability">11. Limitation of liability</H2>
      <P>To the maximum extent permitted by law:</P>
      <P>
        <strong>Each party&rsquo;s total cumulative liability</strong> to the other for
        any claim arising from or related to these Terms or the Hone service is limited
        to the greater of:
      </P>
      <UL>
        <li>
          <strong>US$1,000</strong>, or
        </li>
        <li>
          The fees you paid us for Hone in the 12 months preceding the claim.
        </li>
      </UL>
      <P>For this limit:</P>
      <UL>
        <li>
          <strong>Fees that count</strong> are your Hone subscription fees, the 0.5%
          platform fee in section 8.6 and any other fees for Hone that you agreed with us.
        </li>
        <li>
          <strong>Not counted</strong> are taxes, Stripe&rsquo;s own fees, amounts that were
          refunded, credited or reversed, and the money your clients pay you.
        </li>
        <li>
          <strong>The day of a claim</strong> is the day on which one party first tells the
          other about it in writing.
        </li>
        <li>
          <strong>Other currencies</strong> are converted to US dollars at the daily
          exchange rate that the Bank of Canada published for the day of the claim or, if
          it published none for that day, for the last day before it.
        </li>
      </UL>
      <P>
        Neither party is <strong>liable</strong> to the other for indirect, incidental,
        special, consequential, or punitive damages, including loss of profits,
        revenue, data, or business opportunities. Amounts that section 12 makes a party pay for a third
        party&rsquo;s claim are not excluded by this.
      </P>
      <P>
        <strong>
          We are not liable for any harm caused by a practitioner&rsquo;s use
          or misuse of client data
        </strong>
        , including but not limited to: unauthorized disclosure of client
        information by a practitioner, a practitioner&rsquo;s failure to
        obtain required client consents, a practitioner&rsquo;s negligent or
        wrongful entry of client data, or a practitioner&rsquo;s use of Hone
        in violation of applicable health information, privacy, or
        professional regulations. Practitioners are solely responsible for
        their handling of client data and their compliance with laws governing
        their professional practice.
      </P>
      <P>
        These limits and exclusions do not cover fraud, wilful misconduct, gross
        negligence, fees properly owed, refunds due, your duties under section 12
        in the cases listed in section 12.3 or liability that law does not allow the parties to limit.
      </P>
      <P>
        This limitation applies even if a party has been advised of the
        possibility of such damages and even if a remedy fails its essential
        purpose.
      </P>
      <P>
        Some jurisdictions do not allow these limitations. In those
        jurisdictions, each party&rsquo;s liability is limited to the maximum extent
        permitted by law.
      </P>

      <H2 id="indemnification">12. Claims by third parties</H2>
      <H3 id="third-party-what-you-cover">12.1 What you cover</H3>
      <P>
        If somebody other than you and us, for example a client or a public authority,
        makes a claim against us, you will defend us against it and pay the damages,
        settlements and reasonable legal costs that result from it. This applies only to
        the extent that the claim arises from one of these on your side, which includes
        your team:
      </P>
      <UL>
        <li>Negligence or professional misconduct in the services you provide</li>
        <li>Unlawful activity</li>
        <li>Unauthorized use of client data</li>
        <li>Failure to obtain a consent that is required</li>
        <li>A material breach of your obligations under these Terms</li>
      </UL>
      <P>
        A claim is not covered merely because it concerns your interactions with your
        clients or data you uploaded.
      </P>

      <H3 id="third-party-our-part">12.2 Our own part</H3>
      <P>
        You do not cover a claim to the extent that we caused it or contributed to it.
      </P>

      <H3 id="third-party-limit">12.3 The limit, and when it does not apply</H3>
      <P>
        The limit in section{" "}
        <a href="#limitation-of-liability" className="underline">
          11
        </a>{" "}
        applies to your duties in this section, including the cost of the defence. It
        does not apply to the extent that the claim arises from one of these:
      </P>
      <UL>
        <li>
          Physical injury to a person that negligence or professional misconduct in a
          treatment by you or your team caused
        </li>
        <li>
          Use or disclosure of client data that you knew was not permitted
        </li>
        <li>
          Messages sent to a person through Hone although you knew that the person had
          not agreed to them or had opted out
        </li>
        <li>
          Use of Hone for protected health information although you knew that HIPAA
          requires a business associate agreement for it
        </li>
      </UL>
      <P>
        This list is complete. The matters that section 11 leaves without a limit for both
        parties stay as they are.
      </P>

      <H3 id="third-party-procedure">12.4 Notice, defence and settlement</H3>
      <UL>
        <li>
          <strong>Notice.</strong> We tell you about the claim in writing without undue
          delay and give you the information we have. If we are late, your duty becomes
          smaller only as far as the delay harmed the defence.
        </li>
        <li>
          <strong>Defence.</strong> You run the defence with a qualified lawyer. We may
          take part with a lawyer of our own at our own cost. If you do not take up the
          defence within 14 days after our notice, or sooner where a legal deadline
          requires it, we may run it, and its reasonable cost is part of what you cover.
          Where the limit applies and is used up, you may hand the defence over to us in
          an orderly way.
        </li>
        <li>
          <strong>Cooperation.</strong> Each party gives the other reasonable help and
          takes reasonable steps to keep the damage small.
        </li>
        <li>
          <strong>Settlement.</strong> Neither party may agree to a settlement that admits
          fault of the other or binds the other to pay or to do something, without the
          other&rsquo;s written consent. Neither party may refuse that consent without a good
          reason.
        </li>
      </UL>

      <H2 id="governing-law">13. Governing law and disputes</H2>
      <P>
        These Terms are governed by the laws of the Province of Ontario and
        the federal laws of Canada applicable therein, without regard to
        conflict of laws principles.
      </P>
      <P>
        Any dispute arising from these Terms or use of Hone will be resolved
        in the courts of Ontario, Canada, and you consent to the exclusive
        jurisdiction of these courts.
      </P>
      <P>
        You waive any right to participate in a class action or class
        arbitration against us.
      </P>

      <H2 id="force-majeure">14. Force majeure</H2>
      <P>
        We are not liable for any failure to perform our obligations under
        these Terms when such failure results from causes beyond our
        reasonable control, including but not limited to:
      </P>
      <UL>
        <li>Acts of God, natural disasters, fire, flood, earthquake</li>
        <li>War, terrorism, civil unrest, government action, sanctions</li>
        <li>Pandemic, epidemic, or public health emergency</li>
        <li>
          Internet outages, denial of service attacks, security incidents
          originating from third parties
        </li>
        <li>
          Failure or unavailability of third-party services (including but
          not limited to Supabase, Vercel, AWS, Resend, Twilio,
          Stripe)
        </li>
        <li>
          Power outages, telecommunications failures, infrastructure failures
        </li>
        <li>Labour disputes, strikes</li>
        <li>Changes in law or regulation that materially affect the service</li>
      </UL>
      <P>
        If a force majeure event prevents us from providing the service for
        more than 30 consecutive days, either party may terminate these Terms
        by written notice, with no further liability. The refund in section{" "}
        <a href="#payment-and-billing" className="underline">
          8.4
        </a>{" "}
        still applies.
      </P>

      <H2 id="audit-rights">15. Audit rights</H2>
      <P>
        If you require information about our security practices,
        sub-processors, or data handling to satisfy your own compliance
        obligations, we will provide a summary report on written request to
        privacy@hone.care. Requests are limited to once per calendar year per
        practitioner. We are not required to permit on-site inspections,
        access to our systems beyond the summary report, or audits conducted
        by third parties without our prior written consent.
      </P>

      <H2 id="data-export">16. Data export and return on termination</H2>
      <P>
        Export Your Data before you close your account. The studio&rsquo;s
        owner can use the data export in Settings, which lists what it
        includes. After your account is closed, by you or by us, the
        studio&rsquo;s owner or a representative with proper authority can
        ask for a copy of Your Data within 30 days by emailing
        privacy@hone.care. We prepare that copy by hand.
      </P>
      <P>
        We will provide Your Data in a machine-readable format that we select
        (typically CSV or JSON). We are not obligated to provide data in any
        specific proprietary format, in a format compatible with any specific
        third-party software, or with any specific data transformation or
        restructuring.
      </P>
      <P>
        After termination we may archive Your Data and remove it from everyday
        use. We do not currently guarantee a fixed timetable for permanent
        erasure or for the expiry of backup copies; we review permanent-deletion
        requests and respond based on what can be deleted, subject to applicable
        legal and professional record-retention requirements. Section 5 of
        our <Link href="/privacy#where-we-store-data" className="underline">Privacy Policy</Link>{" "}
        says which backups we keep. This is a limit of
        the present product. It is not a decision to keep Your Data for ever.
      </P>

      <H2 id="changes-to-these-terms">17. Changes to these Terms</H2>
      <P>
        Hone will provide at least 30 days&rsquo; advance notice of material
        subscription price increases. We send it by email. Material changes will be
        communicated appropriately, and fresh affirmative acceptance will be obtained
        where required.
      </P>
      <P>
        We may update these Terms from time to time. Material changes will be
        communicated by email at least 30 days before taking effect.
        Continued use of Hone after changes take effect constitutes acceptance.
        Where these Terms ask for your express agreement, continued use is not
        enough. For an account that already existed, a new version applies only
        from the day named in our email about it, which is at least 30 full days
        after we sent that email. It does not apply to the time before that day.
      </P>
      <P>The current version is always at hone.care/terms.</P>

      <H2 id="miscellaneous">18. Miscellaneous</H2>
      <P>
        <strong>Entire agreement.</strong>{" "}
        These Terms, together with the Privacy Policy, any existing
        agreement, grandfathered arrangement or complimentary access
        arrangement described in section 8, and any offer you accepted,
        constitute the entire agreement between you and us regarding Hone.
      </P>
      <P>
        <strong>Severability.</strong> If any provision is found
        unenforceable, the remaining provisions remain in effect.
      </P>
      <P>
        <strong>No waiver.</strong> Our failure to enforce a provision is not
        a waiver of our right to enforce it later.
      </P>
      <P>
        <strong>Assignment.</strong> You may not assign these Terms without
        our consent. We may assign these Terms in connection with a merger,
        acquisition, or sale of assets.
      </P>
      <P>
        <strong>Independent contractors.</strong> Nothing in these Terms
        creates a partnership, joint venture, or employment relationship.
      </P>
      <P>
        <strong>Anti-reverse engineering.</strong> You will not, and will not
        permit any third party to: (a) reverse engineer, decompile,
        disassemble, or attempt to derive the source code or underlying
        algorithms of Hone; (b) copy or modify Hone&rsquo;s interface,
        features, or functionality for the purpose of creating a competing
        product; (c) use Hone to benchmark or develop a competing service.
        This applies regardless of any local law that would otherwise permit
        such activities, to the maximum extent permitted by law.
      </P>
      <P>
        <strong>Survival.</strong> Sections that by their nature should
        survive termination (including limitation of liability,
        claims by third parties, governing law, and any payment obligations) will
        survive termination of these Terms.
      </P>

      <H2 id="contact">19. Contact</H2>
      <P>
        <strong>General questions:</strong>{" "}
        <a className="underline" href="mailto:hello@hone.care">
          hello@hone.care
        </a>
      </P>
      <P>
        <strong>Website:</strong>{" "}
        <a className="underline" href="https://hone.care">
          https://hone.care
        </a>
      </P>
      <P>
        <strong>Legal notices:</strong> privacy@hone.care
      </P>
      <P>
        <strong>Operator:</strong> Hone Care, Inc., a Delaware corporation
      </P>
    </PolicyLayout>
  );
}
