import Link from "next/link";
import type { ReactNode } from "react";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { OwnerOnlyNotice, SettingsViewHeading, STUDIO_WIDE_SCOPE } from "@/components/settings/view-heading";
import { Card } from "@/components/ui/card";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { createCustomerProfileStore } from "@/lib/sms/customer-profile";
import { realFormState } from "@/lib/sms/kappa-real-form";
import { isSyntheticSender, onSyntheticKappa } from "@/lib/sms/kappa-simulation";
import { readOwnSenderRecovery } from "@/lib/sms/sender-setup-recovery";
import { ownNumberPath } from "@/lib/sms/own-number-countries";
import { pickerProviderKind } from "@/lib/sms/sender-picker";
import { readOwnStudioSmsSender } from "@/lib/sms/sender-status";
import { businessFormOpen, ownNumberSetupOpen, sharedNumberRequestsOpen, tollFreeFormOpen } from "@/lib/sms/setup-availability";
import { readStudioSmsIdentity } from "@/lib/sms/sms-identity";
import { correctByLabel } from "@/lib/sms/carrier-answer";
import { readOpenTextChoice } from "@/lib/sms/text-choice";
import { startedSender, type TextingFacts } from "@/lib/sms/texting-overview";
import { readTextingFacts } from "@/lib/sms/texting-overview-read";
import { studioStatusReader } from "@/lib/sms/studio-twilio";
import { pathForNumber, textingSetupView, type Refusal, type TextingSetupView } from "@/lib/sms/texting-setup-view";
import { CheckForAnswer } from "./CheckForAnswer";
import { ReminderEmails } from "./ReminderEmails";
import { NotApprovedYet, RequestSubmitted } from "./SetupNotices";
import { KappaRealForm } from "./KappaRealForm";
import { SetupFlow } from "./SetupFlow";
import { SetupProgress } from "./SetupProgress";
import { SharedNumberReview } from "./SharedNumberReview";
import { readSimulatorVisits } from "./simulator-visits";
import { SyntheticVerification } from "./SyntheticVerification";
import { TextKindsCard } from "./TextKinds";
import { TextingSettingsCard } from "./TextingSettingsCard";
import { TextSimulator } from "./TextSimulator";
import { TollFreeVerification, type BusinessDetails, type CorrectionToSend } from "./TollFreeVerification";

const SETUP_NOTICE = {
  setting_up: "Your number is still being set up. Check back in a few minutes.",
  setup_failed: "Setup stopped, and Hone has to finish it. You don't need to do anything. Email reminders still go out.",
} as const;

const CHECKED_STATUSES: ReadonlySet<string> = new Set(["awaiting_verification", "active"]);

function waitsForAnswer(facts: TextingFacts): boolean {
  const own = startedSender(facts);
  return own !== null && CHECKED_STATUSES.has(own.status) && facts.approval !== "approved";
}

export default async function TextMessagingSetupPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can change text messages.</OwnerOnlyNotice>;
  }

  const session = await createClient();
  const smsRead = await readOwnStudioSmsSender(session, studio.id);
  const admin = createAdminClient();
  const [facts, recovery, identity, reminders, openTexts] = await Promise.all([
    readTextingFacts({ session, admin, studio }),
    pickerProviderKind(process.env) && practitioner.user_id ? readOwnSenderRecovery(admin, smsRead, studio.id, practitioner.user_id) : null,
    readStudioSmsIdentity(admin, studio.id),
    admin.rpc("studio_texting_reminders_state", { p_studio: studio.id }),
    readOpenTextChoice(admin, studio.id),
  ]);
  const texts = openTexts?.choice ?? null;
  const setupStudio = { studioId: studio.id, studioCreatedAt: studio.created_at };
  const country = facts.country === "US" ? "US" : "CA";
  const ownNumberOpen = ownNumberPath(facts.country) !== null && ownNumberSetupOpen(setupStudio);
  const resumable = recovery !== null && ownNumberOpen;
  const askTwilioAgain = waitsForAnswer(facts) && (await studioStatusReader(admin, studio.id)) !== null;
  const view = textingSetupView(facts, {
    sharedNumberOpen: sharedNumberRequestsOpen(setupStudio),
    ownNumberOpen,
    carrierFormOpen: tollFreeFormOpen(),
    resume: resumable ? recovery.attempt : null,
  });

  const profile = view.kind === "setup" && view.step === 3 && businessFormOpen() ? await createCustomerProfileStore(admin).read(studio.id) : "error";
  const business: BusinessDetails | null = profile === "error" ? null : { status: profile?.status ?? null };
  const synthetic = onSyntheticKappa();
  const simulated = synthetic && smsRead.ok && isSyntheticSender(smsRead.sender?.phone_number ?? null);
  const visits = view.kind === "ready" && view.texting === "test_site" ? await readSimulatorVisits(session, studio) : null;

  const realForm = realFormState();
  const showsRealForm = country === "US" && (realForm.kind === "incomplete" || realForm.kind === "same_account" || (realForm.kind === "ready" && realForm.setup.studioId === studio.id));
  const studioName = studio.name.trim();
  const prefill = {
    displayName: identity?.displayName ?? (studioName && studioName.length <= 30 ? studioName : null),
    helpContact: identity?.helpContact ?? studio.postcare_contact_email ?? null,
  };
  const switches = {
    send_confirmation_sms: studio.send_confirmation_sms === true,
    send_24h_sms_reminders: studio.send_24h_sms_reminders === true,
    send_2h_sms_reminders: studio.send_2h_sms_reminders === true,
    send_waitlist_invitation_sms: studio.send_waitlist_invitation_sms === true,
  };

  function content(): ReactNode {
    switch (view.kind) {
      case "closed":
        return (
          <Card data-testid="setup-closed" className="text-sm">
            {view.reason === "country_missing" ? (
              <p>
                <Link href="/settings/payments/country" className={cx("inline-flex min-h-11 items-center rounded-md underline underline-offset-4", FOCUS_RING)}>Set your studio&apos;s country</Link> first.
              </p>
            ) : (
              <p>Text messages aren&apos;t available for your studio yet. Your emails still go out.</p>
            )}
          </Card>
        );
      case "setup":
        if (view.step === 3) return <ApprovalForm business={business} simulated={simulated} />;
        return view.step === 1
          ? <SetupFlow key={studio.id} options={view.options} step={1} country={country} prefill={prefill} texts={texts} />
          : <SetupFlow key={studio.id} options={[view.path]} step={2} country={country} prefill={prefill} texts={texts} resume={view.resume} />;
      case "waiting":
        return (
          <>
            <SetupProgress step={3} />
            <RequestSubmitted path={view.path} />
            {synthetic && view.path === "shared" ? <SharedNumberReview /> : null}
            {simulated && view.path !== "shared" ? <SyntheticVerification form="number" recorded="Pending" /> : null}
          </>
        );
      case "changes_needed":
        if (view.path === "shared") {
          return <SetupFlow key={studio.id} options={view.options} step={2} country={country} prefill={prefill} changes={{ reason: view.reason }} />;
        }
        if (view.refusal.correction.kind === "with_hone") {
          return (
            <>
              <NotApprovedYet refusal={view.refusal} />
              {simulated ? <SyntheticVerification form="number" recorded="Needs changes" /> : null}
            </>
          );
        }
        return <ApprovalForm business={null} simulated={simulated} changes={{ refusal: view.refusal, sendBy: sendBy(view.refusal, studio.timezone) }} />;
      case "ready":
        return (
          <>
            <TextingSettingsCard key={studio.id} status={view.texting} number={view.number} initial={switches} emails={studio} ownNumber={view.ownNumber} />
            {view.unfinished ? (
              <SetupFlow options={[pathForNumber(view.unfinished.phoneNumber)]} step={2} country={country} prefill={prefill} resume={view.unfinished} />
            ) : null}
            {visits ? <TestSiteTools><TextSimulator visits={visits} /></TestSiteTools> : null}
          </>
        );
      case "stopped":
        if (view.reason === "setting_up" || view.reason === "setup_failed") {
          return <Card data-testid="setup-stopped" className="text-sm"><p role="status">{SETUP_NOTICE[view.reason]}</p></Card>;
        }
        return (
          <TextingSettingsCard key={studio.id} status={view.reason} number={view.phone ? { kind: "own", phone: view.phone } : null} initial={switches} emails={studio} />
        );
    }
  }

  return (
    <section className="flex flex-col gap-10" data-setup-view={view.kind}>
      <SettingsViewHeading title="Text messages" scope={STUDIO_WIDE_SCOPE} />
      <div className="flex flex-col gap-5">{content()}</div>
      {texts && ownNumberOpen && showsChoice(view) ? <TextKindsCard choice={texts} /> : null}
      {reminders.data === "on" && ownNumberOpen && (view.kind === "setup" || (view.kind === "changes_needed" && view.path !== "shared" && view.refusal.correction.kind !== "with_hone")) ? <ReminderEmails /> : null}
      {askTwilioAgain ? <CheckForAnswer /> : null}
      {showsRealForm ? <KappaRealForm state={realForm.kind === "ready" ? { kind: "ready" } : realForm} /> : null}
    </section>
  );
}

function showsChoice(view: TextingSetupView): boolean {
  return (view.kind === "setup" && view.step === 3) || ((view.kind === "waiting" || view.kind === "changes_needed") && view.path !== "shared");
}

function sendBy({ correction }: Refusal, timeZone: string | null): string | null {
  return correction.kind === "open" && correction.by ? correctByLabel(correction.by, timeZone) : null;
}

function ApprovalForm(props: { business: BusinessDetails | null; simulated: boolean; changes?: CorrectionToSend }) {
  return (
    <>
      <SetupProgress step={3} />
      <TollFreeVerification {...props} />
    </>
  );
}

function TestSiteTools({ children }: { children: ReactNode }) {
  return (
    <details data-testid="test-site-tools">
      <summary className={cx("inline-flex min-h-[44px] cursor-pointer items-center rounded-md text-sm font-medium", FOCUS_RING)}>Test site tools</summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}
