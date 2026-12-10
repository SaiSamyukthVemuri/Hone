import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { PendingLink } from "@/components/pending-link";
import {
  OwnerOnlyNotice,
  SettingsViewHeading,
  STUDIO_WIDE_SCOPE,
} from "@/components/settings/view-heading";
import { SmsSettingsForm } from "../SmsSettingsForm";
import { getRequiredAppOrigin } from "@/lib/app-origin";
import { smsManageUrlFor } from "@/lib/sms/send-appointment";
import { previewStartsAt, smsPreviewShortUrl, studioSmsPreviews } from "@/lib/sms/preview";

export default async function StudioTextMessagesPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return (
      <OwnerOnlyNotice>
        Only studio owners can change studio settings.
      </OwnerOnlyNotice>
    );
  }
  return (
    <section className="flex flex-col gap-8">
      <SettingsViewHeading
        title="Text-message preferences"
        scope={STUDIO_WIDE_SCOPE}
      >
        Which messages your studio sends by text. Setting up the sending number
        is separate:{" "}
        <PendingLink
          href="/settings/integrations/text-messaging"
          pendingLabel="Loading settings…"
          className="underline"
        >
          Integrations &gt; Text-message setup
        </PendingLink>
        .
      </SettingsViewHeading>
      <SmsSettingsForm
        initial={{
          send_confirmation_sms: studio.send_confirmation_sms,
          send_24h_sms_reminders: studio.send_24h_sms_reminders,
          send_2h_sms_reminders: studio.send_2h_sms_reminders,
        }}
      />
      <SmsPreviewList
        previews={studioSmsPreviews({
          studioName: studio.name,
          timezone: studio.timezone,
          startsAt: previewStartsAt(new Date()),
          shortUrl: smsPreviewShortUrl(getRequiredAppOrigin()),
          manageLink: smsManageUrlFor(studio, "manage") !== null,
        })}
      />
    </section>
  );
}

function SmsPreviewList({ previews }: { previews: ReturnType<typeof studioSmsPreviews> }) {
  return (
    <div className="flex flex-col gap-4" data-testid="sms-preview">
      <div>
        <h2 className="text-lg font-semibold">What your clients receive</h2>
        <p className="text-sm text-neutral-600">
          The exact text, with your studio&apos;s name as it will appear. Each text carries its own link in place of the
          example link. A longer studio name is shortened at a word so the text fits one message.
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {previews.map((p) => (
          <li key={p.title} className="rounded-md border p-3">
            <p className="text-sm font-medium">{p.title}</p>
            <p className="mt-1 whitespace-pre-wrap break-words font-mono text-sm" data-testid="sms-preview-body">
              {p.body}
            </p>
            <p className="mt-1 text-xs text-neutral-600">{p.units === null ? "Not a single text" : `${p.units} of 160 characters`}</p>
          </li>
        ))}
      </ul>
    </div>
  );
}
