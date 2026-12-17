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
import { previewStartsAt, smsPreviewLinks, studioSmsPreviews, type SmsPreview, type SmsPreviewText } from "@/lib/sms/preview";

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
          invitationExpiresAt: previewStartsAt(new Date()),
          links: smsPreviewLinks(getRequiredAppOrigin(), smsManageUrlFor(studio, "manage") !== null),
          intakeReminders: studio.send_intake_reminders !== false,
        })}
      />
    </section>
  );
}

function PreviewText({ label, text }: { label: string; text: SmsPreviewText }) {
  return (
    <div className="mt-2">
      <p className="text-xs font-medium uppercase tracking-wide text-neutral-600">{label}</p>
      <p className="mt-1 whitespace-pre-wrap break-words font-mono text-sm" data-testid="sms-preview-body">
        {text.body}
      </p>
      <p className="mt-1 text-xs text-neutral-600">
        {text.units === null ? "Longer than one standard text" : text.units <= 160 ? `${text.units} of 160 characters, one text` : `${text.units} characters, more than one text`}
      </p>
    </div>
  );
}

function SmsPreviewList({ previews }: { previews: SmsPreview[] }) {
  return (
    <div className="flex flex-col gap-4" data-testid="sms-preview">
      <div>
        <h2 className="text-lg font-semibold">What your clients receive</h2>
        <p className="text-sm text-neutral-600">
          Built the same way as the real texts, with your studio&apos;s name. Links are examples of the real length,
          except that a confirmation for a visit booked, rebooked or rescheduled online has a shorter link today.
          &ldquo;Now&rdquo; is what clients receive today. &ldquo;After the short-link update&rdquo; is what they will
          receive once short links are switched on; if a short link can&apos;t be created for a message, that message is
          sent the way it is now.
        </p>
      </div>
      <ul className="flex flex-col gap-3">
        {previews.map((p) => (
          <li key={p.title} className="rounded-md border p-3">
            <p className="text-sm font-medium">{p.title}</p>
            <PreviewText label={p.after ? "Now" : "Now and after the short-link update"} text={p.now} />
            {p.after ? <PreviewText label="After the short-link update" text={p.after} /> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
