import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { resolveStudioSmsSender } from "@/lib/sms/studio-sender";
import { PendingLink } from "@/components/pending-link";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { SmsSenderStatusCard } from "../SmsSenderStatusCard";
import { SenderPicker } from "./SenderPicker";
import { PickerUnavailableNotice } from "./SenderPickerSteps";
import { pickerVisibility } from "@/lib/sms/sender-picker-copy";
import { senderPricing } from "@/lib/sms/sender-pricing";
import {
  presentSenderStatus,
  readOwnStudioSmsSender,
  senderApproval,
} from "@/lib/sms/sender-status";

// Integrations > Text-message setup. Owner-only. The status card is a READ through the CALLER'S OWN session client, deliberately: 0191's
// owner policy and column grant decide whether a row comes back and which columns it carries. While the studio has no live sender, the
// owner can choose a new number or connect an existing one (SenderPicker -> ./actions.ts, HON-93 (e)); that path is owner-only in the
// database too, and this page itself constructs no provider and calls no orchestration. Which messages the studio sends is a separate
// page (Studio > Text-message preferences), linked both ways.
export default async function TextMessagingSetupPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can view the text-message sending number.</OwnerOnlyNotice>;
  }

  const smsRead = await createClient().then((supabase) =>
    readOwnStudioSmsSender(supabase, studio.id),
  );

  // HON-93 slice 4: "approved" is 0423's answer, which only the service role may ask (it joins the service-only campaign bindings). It is
  // asked for THIS owner's own studio id, after the owner check above, and only the derived approved/pending/unknown reaches the page.
  const approval =
    smsRead.ok && smsRead.sender?.status === "active"
      ? senderApproval(await resolveStudioSmsSender(createAdminClient(), studio.id), smsRead.sender.phone_number)
      : "unknown";
  const view = presentSenderStatus(smsRead, approval);
  const visibility = pickerVisibility(view.tone);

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
      {/* HON-93 (e): offered only while the studio has no live sender; 0191 keeps one per studio either way. */}
      {visibility === "picker" ? <SenderPicker
          pricing={senderPricing(process.env)}
          identityPrefill={{
            displayName: studio.name && studio.name.trim().length <= 30 ? studio.name.trim() : null,
            helpContact: studio.postcare_contact_email ?? null,
          }}
        /> : <PickerUnavailableNotice visibility={visibility} />}
    </section>
  );
}
