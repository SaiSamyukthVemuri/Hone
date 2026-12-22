import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { readOwnSenderReading } from "@/lib/sms/sender-approval-read";
import { PendingLink } from "@/components/pending-link";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { SmsSenderStatusCard } from "../SmsSenderStatusCard";
import { NumberChoice } from "./NumberChoice";
import { SenderPicker } from "./SenderPicker";
import { PickerUnavailableNotice } from "./SenderPickerSteps";
import { SetupProgress } from "./SetupSteps";
import { SharedNumberSetup } from "./SharedNumberSetup";
import type { SetupFacts } from "./setup-steps";
import { TollFreeVerification } from "./TollFreeVerification";
import { BusinessProfile } from "./BusinessProfile";
import { SyntheticVerification } from "./SyntheticVerification";
import { TextSimulator } from "./TextSimulator";
import { readSimulatorVisits } from "./simulator-visits";
import { isSyntheticSender, onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { readSimulatedRegistration } from "@/lib/sms/kappa-carrier-review";
import { SIMULATED_REGISTRATION_COPY } from "./simulator-copy";
import { createCustomerProfileStore, customerProfileStatusLine } from "@/lib/sms/customer-profile";
import { TOLL_FREE_E164 } from "@/lib/sms/provider/types";
import { pickerVisibility } from "@/lib/sms/sender-picker-copy";
import { readOwnSenderRecovery } from "@/lib/sms/sender-setup-recovery";
import { pickerProviderKind } from "@/lib/sms/sender-picker";
import { tollFreeVerificationOpen } from "@/lib/sms/toll-free-verification-open";
import { getStudioPaymentJurisdiction } from "@/lib/billing/payment-jurisdiction-server";
import { ownerTextingConfigured, ownerTextingEligible, projectOwnerTextingState } from "@/lib/sms/owner-texting-state";
import { readSharedNumberSetup, type SharedNumberState } from "@/lib/sms/shared-number-setup";
import { readStudioSmsIdentity } from "@/lib/sms/sms-identity";
import { studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { outboundSmsDeliveryAuthorized } from "@/lib/sms/twilio";
import {
  presentSenderStatus,
  readOwnStudioSmsSender,
} from "@/lib/sms/sender-status";

export default async function TextMessagingSetupPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can view the text-message sending number.</OwnerOnlyNotice>;
  }

  const smsRead = await createClient().then((supabase) =>
    readOwnStudioSmsSender(supabase, studio.id),
  );

  const provider = pickerProviderKind(process.env);
  const admin = createAdminClient();
  const [reading, recovery] = await Promise.all([
    smsRead.ok
      ? readOwnSenderReading(admin, studio.id, smsRead.sender?.status === "active" || smsRead.sender?.status === "awaiting_verification" ? smsRead.sender.phone_number : null)
      : { approval: "unknown" as const, texting: "none" as const, reason: null },
    provider && practitioner.user_id ? readOwnSenderRecovery(admin, smsRead, studio.id, practitioner.user_id) : null,
  ]);
  const jurisdiction = await getStudioPaymentJurisdiction(studio.id);
  const country = jurisdiction.ok ? jurisdiction.jurisdiction.country : null;
  const [identity, sharedRead] = await Promise.all([
    readStudioSmsIdentity(admin, studio.id),
    country === "CA" ? readSharedNumberSetup(admin, studio.id) : null,
  ]);
  const shared: SharedNumberState = reading.texting === "shared" ? { kind: "approved" } : (sharedRead ?? { kind: "not_requested" });
  const status = presentSenderStatus(smsRead, reading.approval, reading.texting, reading.reason);
  const view = status.status === "provisioning" && recovery
    ? { ...status, headline: "Setup can be resumed", detail: "The previous setup attempt stopped before finishing." }
    : status;
  const visibility = pickerVisibility(view.tone, provider, recovery !== null);
  const recoveryUnavailable = view.status === "error" && !recovery && provider !== null;
  const tollFree = smsRead.ok && smsRead.sender?.phone_number && TOLL_FREE_E164.test(smsRead.sender.phone_number) ? smsRead.sender : null;
  const verificationOpen =
    tollFree !== null &&
    pickerProviderKind(process.env) !== null &&
    tollFreeVerificationOpen(tollFree.status, reading.approval);
  const canSubmitVerification = ["not_filed", "needs_changes", "rejected", "unknown"].includes(reading.approval);
  const profile = verificationOpen ? await createCustomerProfileStore(admin).read(studio.id) : null;
  const profileStatus = profile && profile !== "error" ? profile.status : null;
  const sender = smsRead.ok ? smsRead.sender : null;
  const simulated = onSyntheticKappa() && isSyntheticSender(sender?.phone_number ?? null);
  const simulatedLocalReview = simulated && sender?.status === "active" && !tollFree && !["approved", "paused", "unknown"].includes(reading.approval);
  const registration = simulatedLocalReview ? await readSimulatedRegistration(admin, studio.id, sender.phone_number) : null;
  const step = registration === "Draft" || registration === "Needs changes" ? SIMULATED_REGISTRATION_COPY[registration] : null;
  const simulatorVisits = simulated && sender?.status === "active" && reading.approval === "approved"
    ? await createClient().then((supabase) => readSimulatorVisits(supabase, studio))
    : null;
  const owner = smsRead.ok
    ? projectOwnerTextingState({
        sender: sender ? { status: sender.status, phoneNumber: sender.phone_number } : null,
        approval: reading.approval,
        profile: profileStatus,
        gates: {
          eligible: ownerTextingEligible(reading.texting),
          consent: studio.send_confirmation_sms || studio.send_24h_sms_reminders || studio.send_2h_sms_reminders,
          configured: ownerTextingConfigured({
            sender: sender ? { status: sender.status, phoneNumber: sender.phone_number } : null,
            approval: reading.approval,
            allowlisted: studioMaySendSms(studio.id),
          }),
          productionAuthorized: simulated || outboundSmsDeliveryAuthorized(),
        },
      })
    : undefined;

  const offersChoice = country === "CA" && !recovery && (view.tone === "none" || view.tone === "retired");
  const textingOn = offersChoice ? shared.kind === "approved" && (reading.texting === "shared" || onSyntheticKappa()) : owner?.state === "active";
  const facts: SetupFacts = {
    country,
    path: offersChoice ? "shared" : "own",
    sender: smsRead.ok ? (sender ? { status: sender.status, phoneNumber: sender.phone_number } : null) : "unreadable",
    resumable: recovery !== null,
    claimedNumber: recovery?.attempt.phoneNumber ?? null,
    approval: reading.approval,
    simulatedRegistration: registration,
    detailsConfirmed: identity !== null,
    mobileVerified: false,
    shared: shared.kind,
    texting: reading.texting === "paused" ? "paused" : textingOn ? "on" : "off",
    openStep: null,
  };
  const studioName = studio.name.trim();
  const prefill = {
    displayName: identity?.displayName ?? (studioName && studioName.length <= 30 ? studioName : null),
    helpContact: identity?.helpContact ?? studio.postcare_contact_email ?? null,
  };
  const ownNumber = visibility === "picker"
    ? <SenderPicker country={country} resume={recovery?.attempt ?? null} detailsConfirmed={identity !== null} identityPrefill={prefill} />
    : <PickerUnavailableNotice visibility={visibility} />;
  const setupClosed = recoveryUnavailable || view.status === "awaiting_verification" || view.status === "suspended";

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Text messages" scope={STUDIO_WIDE_SCOPE}>
        The sending number for {studio.name}. Which messages are sent is chosen
        under{" "}
        <PendingLink
          href="/settings/studio/text-messages"
          pendingLabel="Loading settings…"
          className="underline"
        >
          Studio &gt; Text-message preferences
        </PendingLink>
        .
      </SettingsViewHeading>
      <SmsSenderStatusCard
        view={step ? { ...view, tone: step.tone, headline: step.headline, detail: step.detail, recovery: "none" } : view}
        owner={owner && step ? { ...owner, label: step.label, instruction: step.instruction } : owner}
      />
      <SetupProgress key={`setup-${studio.id}`} facts={facts}>
        {verificationOpen && profile !== "error" ? (
          <BusinessProfile
            key={studio.id}
            statusLine={customerProfileStatusLine(profileStatus)}
            canSubmit={pickerProviderKind(process.env) !== null && (profileStatus === null || profileStatus === "draft" || profileStatus === "rejected")}
            simulatedPending={simulated && (profileStatus === "pending_review" || profileStatus === "in_review")}
          />
        ) : null}
        {verificationOpen ? <TollFreeVerification key={studio.id} canSubmit={canSubmitVerification} simulatedPending={simulated && reading.approval === "pending"} /> : null}
        {registration ? <SyntheticVerification title="Carrier registration" form="number" recorded={registration} /> : null}
        {recoveryUnavailable && view.recovery === "retry" && (
          <p className="text-sm">Hone could not load the saved setup. Reload to try again.</p>
        )}
        {setupClosed ? null : offersChoice ? (
          <NumberChoice shared={<SharedNumberSetup state={shared} prefill={prefill} timezone={studio.timezone} />} own={ownNumber} />
        ) : ownNumber}
      </SetupProgress>
      {simulatorVisits ? <TextSimulator visits={simulatorVisits} /> : null}
    </section>
  );
}
