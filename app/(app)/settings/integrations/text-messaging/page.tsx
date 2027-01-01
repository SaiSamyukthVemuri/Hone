import type { ReactNode } from "react";
import Link from "next/link";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { Card } from "@/components/ui/card";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { appointmentSmsConsentText } from "@/lib/sms/appointment-sms-copy";
import { clientAppointmentText } from "@/lib/sms/client-sms-availability";
import { readCanadianEnrollment } from "@/lib/sms/canadian-enrollment";
import { ordinaryUsTextFunding, pilotMayAccept, readUsSmsPilot } from "@/lib/sms/us-sms-pilot";
import { readUsTextingEntitlement, type UsTextingStage } from "@/lib/sms/us-texting-entitlement";
import { createCustomerProfileStore } from "@/lib/sms/customer-profile";
import { readOwnSenderRecovery } from "@/lib/sms/sender-setup-recovery";
import { planForNewNumber } from "@/lib/sms/number-plan";
import { ownNumberPath } from "@/lib/sms/own-number-countries";
import { pickerProviderKind } from "@/lib/sms/sender-picker";
import { NUMBER_SELECTION_HELD, type PickerResume } from "@/lib/sms/sender-picker-copy";
import { numberInScope, studioMaySendSms } from "@/lib/sms/studio-allowlist";
import { readOwnStudioSmsSender } from "@/lib/sms/sender-status";
import { businessFormOpen, ownNumberServiceOpen, ownNumberSetupOpen, tollFreeFormOpen } from "@/lib/sms/setup-availability";
import { readStudioSmsIdentity } from "@/lib/sms/sms-identity";
import { correctByLabel } from "@/lib/sms/carrier-answer";
import { readOpenTextChoice } from "@/lib/sms/text-choice";
import { startedSender, type TextingFacts } from "@/lib/sms/texting-overview";
import { readTextingFacts } from "@/lib/sms/texting-overview-read";
import { studioStatusReader } from "@/lib/sms/studio-twilio";
import { pathForNumber, textingSetupView, type Refusal, type TextingSetupView } from "@/lib/sms/texting-setup-view";
import { AppointmentChangeSettings } from "./AppointmentChangeSettings";
import { canadianOffer } from "./canadian-offer";
import { CheckForAnswer } from "./CheckForAnswer";
import { OwnerDeliveryHistory } from "./OwnerDeliveryHistory";
import { OwnerSmsRenewals } from "./OwnerSmsRenewals";
import { ReminderEmails } from "./ReminderEmails";
import { NotApprovedYet, RequestSubmitted } from "./SetupNotices";
import { SetupFlow } from "./SetupFlow";
import { setupAgreement } from "./setup-agreement";
import { SetupProgress } from "./SetupProgress";
import { TextKindsCard } from "./TextKinds";
import { TextingSettingsCard } from "./TextingSettingsCard";
import { TurnOnTexts } from "./TurnOnTexts";
import { UsSmsPilot } from "./UsSmsPilot";
import { TollFreeVerification, type BusinessDetails, type CorrectionToSend } from "./TollFreeVerification";

const SETUP_NOTICE = {
  setting_up: "Your number is still being set up. Check back in a few minutes.",
  setup_failed: "Setup stopped, and Hone has to finish it. You don't need to do anything. Your email settings stay the same.",
} as const;

const CHECKED_STATUSES: ReadonlySet<string> = new Set(["awaiting_verification", "active"]);

function waitsForAnswer(facts: TextingFacts): boolean {
  const own = startedSender(facts);
  return own !== null && CHECKED_STATUSES.has(own.status) && facts.approval !== "approved";
}

function entitlementStage(facts: TextingFacts): UsTextingStage {
  if (!startedSender(facts)) return "setup";
  if (facts.approval === "needs_changes" || facts.approval === "rejected") return "correction";
  if (facts.approval === "not_filed") return "filing";
  if (facts.approval === "approved") return "launch";
  return "setup";
}

export default async function TextMessagingSetupPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner" || !practitioner.active || !practitioner.user_id || practitioner.studio_id !== studio.id) {
    return <OwnerOnlyNotice>Only studio owners can change text messages.</OwnerOnlyNotice>;
  }

  const session = await createClient();
  const smsRead = await readOwnStudioSmsSender(session, studio.id);
  const admin = createAdminClient();
  const [facts, recovery, identity, reminders, openTexts, changes] = await Promise.all([
    readTextingFacts({ session, admin, studio }),
    pickerProviderKind(process.env) && practitioner.user_id ? readOwnSenderRecovery(admin, smsRead, studio.id, practitioner.user_id) : null,
    readStudioSmsIdentity(admin, studio.id),
    admin.rpc("studio_texting_reminders_state", { p_studio: studio.id }),
    readOpenTextChoice(admin, studio.id),
    AppointmentChangeSettings({ studioId: studio.id }),
  ]);
  const setupStudio = { studioId: studio.id, studioCreatedAt: studio.created_at };
  const sharedRoute = facts.country === "CA" && !studioMaySendSms(studio.id);
  const policy = sharedRoute ? await readCanadianEnrollment(admin, studio.id) : null;
  const offer = policy?.state === "off" ? canadianOffer(studio, practitioner.user_id, policy) : null;
  const us = ownNumberPath(facts.country) !== null
    ? await readUsTextingEntitlement(admin, studio.id, entitlementStage(facts), practitioner.user_id) : null;
  const pilot = facts.country === "US" ? await readUsSmsPilot(admin, studio.id, practitioner.user_id) : "unavailable";
  const receipt = typeof pilot === "object" ? pilot.receipt : null;
  const limited = us === "sponsored" && receipt?.state === "accepted" ? receipt : null;
  const ordinary = ordinaryUsTextFunding(us, pilot);
  const funded = ordinary || limited !== null;
  // Constraint: a limited grant uses its own choices. Never substitute setup defaults on approval.
  const texts = ordinary || pilot === "unavailable" ? openTexts?.choice ?? null : null;
  const ownNumberOpen = us === "legacy" ? ownNumberSetupOpen(setupStudio) : funded && ownNumberServiceOpen();
  // Constraint: a held number can need a correction after initial setup is closed.
  const mayFile = us === "legacy" ? numberInScope(studio.id) : funded;
  const shared = facts.country === "CA" && facts.route.kind !== "own";
  const held = (us !== null && us !== "legacy" && !funded) || (sharedRoute && shared && policy?.state !== "on");
  const resumable = recovery !== null && ownNumberOpen;
  const askTwilioAgain = waitsForAnswer(facts) && (await studioStatusReader(admin, studio.id)) !== null;
  async function checkedView(): Promise<TextingSetupView> {
    const view = textingSetupView(facts, {
      ownNumberOpen,
      carrierFormOpen: mayFile && tollFreeFormOpen(),
      resume: resumable ? recovery.attempt : null,
    });
    if ((view.kind === "turn_on" && !offer) || (view.kind === "ready" && held)) {
      return { kind: "stopped", reason: us === "paused" ? "paused" : "unreadable", phone: view.kind === "ready" && !shared ? view.number?.phone ?? null : null };
    }
    if (view.kind === "closed" && us !== null) {
      if (us === "no_plan" || us === "sponsor_revoked" || us === "sponsor_expired") return { kind: "closed", reason: "no_plan" };
      if (us === "unreadable" || us === "billing_review") return { kind: "stopped", reason: "unreadable", phone: null };
    }
    if (view.kind !== "setup" || view.step !== 1 || us !== "legacy") return view;
    const plan = await planForNewNumber(admin, studio.id);
    if (plan === "no_plan") return { kind: "closed", reason: "no_plan" };
    if (plan === "unreadable") return { kind: "stopped", reason: "unreadable", phone: null };
    return view;
  }
  const view = await checkedView();

  const profile = view.kind === "setup" && view.step === 3 && mayFile && businessFormOpen() ? await createCustomerProfileStore(admin).read(studio.id) : "error";
  const business: BusinessDetails | null = profile === "error" ? null : { status: profile?.status ?? null };

  const studioName = studio.name.trim();
  const prefill = {
    displayName: identity?.displayName ?? (studioName && studioName.length <= 30 ? studioName : null),
    helpContact: identity?.helpContact ?? studio.postcare_contact_email ?? null,
  };
  const country = facts.country === "US" ? "US" : "CA";
  const switches = {
    send_confirmation_sms: studio.send_confirmation_sms === true,
    send_24h_sms_reminders: studio.send_24h_sms_reminders === true,
    send_2h_sms_reminders: studio.send_2h_sms_reminders === true,
    send_waitlist_invitation_sms: studio.send_waitlist_invitation_sms === true,
  };

  // Constraint: preview the saved intersection before carrier review. Only client_sms_scope can make the real offer.
  const preview = limited && showsChoice(view) && identity
    ? clientAppointmentText(appointmentSmsConsentText(identity.displayName), {
      confirmations: limited.choices.confirmations && switches.send_confirmation_sms,
      reminder_24h: limited.choices.reminder_24h && switches.send_24h_sms_reminders,
      reminder_2h: limited.choices.reminder_2h && switches.send_2h_sms_reminders,
    }, identity.displayName)
    : null;

  const offOnly = held || (facts.route.kind !== "shared" && facts.route.kind !== "own");
  const managed = (sharedRoute && policy?.mode !== "legacy") || (us !== null && us !== "legacy");
  const hasSavedChoices = Object.values(switches).includes(true);
  const showOffControls = managed && hasSavedChoices && view.kind !== "ready"
    && (view.kind !== "stopped" || view.reason === "setup_failed" || view.reason === "setting_up");

  const ownerId = practitioner.user_id;
  function setupForm(path: ReturnType<typeof pathForNumber>, resume: PickerResume | null) {
    const agreement = setupAgreement(studio.id, ownerId, path);
    const recoveryAgreement = resume && smsRead.ok && smsRead.sender ? setupAgreement(studio.id, ownerId, path, resume, smsRead.sender) : null;
    return (
      <SetupFlow key={recoveryAgreement ?? agreement} path={path} step={resume ? 2 : 1}
        agreement={agreement} recoveryAgreement={recoveryAgreement} country={country} prefill={prefill}
        texts={view.kind === "setup" ? texts : null} resume={resume} />
    );
  }

  function content(): ReactNode {
    switch (view.kind) {
      case "closed":
        if (us === "account_stopped" && receipt?.state === "accepted") {
          return <Card data-testid="setup-closed" className="text-sm">{NUMBER_SELECTION_HELD}</Card>;
        }
        if (view.reason === "no_plan" && (receipt?.state === "offered" || receipt?.state === "accepted")) {
          return <Card data-testid="setup-closed" className="text-sm">Text setup is off. Your email settings stay the same.</Card>;
        }
        return (
          <Card data-testid="setup-closed" className="text-sm">
            {view.reason === "country_missing" ? (
              <p>Hone doesn&apos;t have your studio&apos;s country yet. Contact Hone support to add it.</p>
            ) : view.reason === "no_plan" ? (
              <p>
                {managed ? "Texting requires an eligible plan. Your email settings stay the same." : "Texts come with a Hone plan. Your email settings stay the same."}{" "}
                <Link href="/settings/subscription" className={cx("inline-flex min-h-11 items-center rounded-md underline underline-offset-4", FOCUS_RING)}>See your plan</Link>
              </p>
            ) : (
              <p>Text setup isn&apos;t open for your studio yet. Your email settings stay the same.</p>
            )}
          </Card>
        );
      case "turn_on":
        return offer ? <TurnOnTexts key={offer.proof} offer={offer} /> : null;
      case "setup":
        if (view.step === 3) return <ApprovalForm business={business} />;
        return setupForm(view.path, view.step === 2 ? view.resume : null);
      case "waiting":
        return (
          <>
            <SetupProgress step={3} />
            <RequestSubmitted path={view.path} />
          </>
        );
      case "changes_needed":
        return view.refusal.correction.kind === "with_hone"
          ? <NotApprovedYet refusal={view.refusal} />
          : <ApprovalForm business={null} changes={{ refusal: view.refusal, sendBy: sendBy(view.refusal, studio.timezone) }} />;
      case "ready":
        return (
          <>
            <TextingSettingsCard key={limited?.proof ?? studio.id} studioId={studio.id} pilot={limited}
              status={view.texting} offOnly={offOnly} shared={shared} number={view.number} initial={switches}
              emails={studio} ownNumber={view.ownNumber} />
            {view.unfinished ? setupForm(pathForNumber(view.unfinished.phoneNumber), view.unfinished) : null}
          </>
        );
      case "stopped":
        if (view.reason === "setting_up" || view.reason === "setup_failed") {
          return <Card data-testid="setup-stopped" className="text-sm"><p role="status">{SETUP_NOTICE[view.reason]}</p></Card>;
        }
        return (
          <TextingSettingsCard key={studio.id} studioId={studio.id} status={view.reason} offOnly shared={shared} number={view.phone ? { kind: "own", phone: view.phone } : null} initial={switches} emails={studio} />
        );
    }
  }

  return (
    <section className="flex flex-col gap-10" data-setup-view={view.kind}>
      <SettingsViewHeading title="Text messages" scope={STUDIO_WIDE_SCOPE} />
      {receipt && (
        <UsSmsPilot key={receipt.proof} initial={receipt} canAccept={pilotMayAccept(us)} preview={preview} />
      )}
      {pilot === "unreadable" && <p role="alert" className="text-sm">We couldn’t verify sponsorship details. Reload to check.</p>}
      <div className="flex flex-col gap-5">
        {funded && view.kind === "setup" ? (
          <p className="text-sm text-fg-muted" data-testid="texting-funding">
            {us === "sponsored" ? "Hone is sponsoring your studio’s text setup." : "Your paid Hone plan includes text setup."}
          </p>
        ) : null}
        {content()}
        {showOffControls && <TextingSettingsCard key={studio.id} studioId={studio.id} status="closed" offOnly shared={shared} number={null} initial={switches} emails={studio} />}
      </div>
      {changes}
      {texts && ownNumberOpen && showsChoice(view) ? <TextKindsCard choice={texts} /> : null}
      {reminders.data === "on" && ownNumberOpen && (view.kind === "setup" || (view.kind === "changes_needed" && view.refusal.correction.kind !== "with_hone")) ? <ReminderEmails /> : null}
      {askTwilioAgain ? <CheckForAnswer /> : null}
      <OwnerSmsRenewals key={studio.id} studioId={studio.id} />
      <OwnerDeliveryHistory key={"delivery-" + studio.id} studioId={studio.id} timezone={studio.timezone} />
    </section>
  );
}

function showsChoice(view: TextingSetupView): boolean {
  return (view.kind === "setup" && view.step === 3) || view.kind === "waiting" || view.kind === "changes_needed";
}

function sendBy({ correction }: Refusal, timeZone: string | null): string | null {
  return correction.kind === "open" && correction.by ? correctByLabel(correction.by, timeZone) : null;
}

function ApprovalForm(props: { business: BusinessDetails | null; changes?: CorrectionToSend }) {
  return (
    <>
      <SetupProgress step={3} />
      <TollFreeVerification {...props} />
    </>
  );
}
