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
import { SenderPicker } from "./SenderPicker";
import { PickerUnavailableNotice } from "./SenderPickerSteps";
import { pickerVisibility, resumableAttempt } from "@/lib/sms/sender-picker-copy";
import { senderPricing } from "@/lib/sms/sender-pricing";
import { pickerProviderKind } from "@/lib/sms/sender-picker";
import { syncStudioCampaignBinding } from "@/lib/sms/campaign-binding-sync";
import { twilioCampaignStatusReader } from "@/lib/sms/provider";
import {
  presentSenderStatus,
  readOwnStudioSmsSender,
} from "@/lib/sms/sender-status";

async function refreshTollFreeVerification(studioId: string): Promise<boolean> {
  if (pickerProviderKind(process.env) !== "live") return false;
  try {
    const out = await syncStudioCampaignBinding({ admin: createAdminClient(), provider: twilioCampaignStatusReader, studioId });
    return out.result === "recorded";
  } catch {
    return false;
  }
}

export default async function TextMessagingSetupPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can view the text-message sending number.</OwnerOnlyNotice>;
  }

  const readSender = () => createClient().then((supabase) => readOwnStudioSmsSender(supabase, studio.id));
  let smsRead = await readSender();
  if (smsRead.ok && smsRead.sender?.status === "awaiting_verification" && (await refreshTollFreeVerification(studio.id))) {
    smsRead = await readSender();
  }

  const reading = smsRead.ok
    ? await readOwnSenderReading(
        createAdminClient(),
        studio.id,
        smsRead.sender?.status === "active" || smsRead.sender?.status === "awaiting_verification" ? smsRead.sender.phone_number : null,
      )
    : { approval: "unknown" as const, texting: "none" as const, reason: null };
  const view = presentSenderStatus(smsRead, reading.approval, reading.texting, reading.reason);
  const visibility = pickerVisibility(view.tone, pickerProviderKind(process.env));

  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading title="Text-message setup" scope={STUDIO_WIDE_SCOPE}>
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
      <SmsSenderStatusCard view={view} />
      {visibility === "picker" ? <SenderPicker
          pricing={senderPricing(process.env)}
          resume={resumableAttempt(smsRead)}
          identityPrefill={{
            displayName: studio.name && studio.name.trim().length <= 30 ? studio.name.trim() : null,
            helpContact: studio.postcare_contact_email ?? null,
          }}
        /> : <PickerUnavailableNotice visibility={visibility} />}
    </section>
  );
}
