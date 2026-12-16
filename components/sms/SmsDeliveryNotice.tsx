import { smsDeliveryNoticeText, type SmsDeliveryFailure } from "@/lib/sms/owner-delivery-notice";

export function SmsDeliveryNotice({
  failure,
  latestEmailDelivered,
}: {
  failure: SmsDeliveryFailure | null;
  latestEmailDelivered: boolean;
}) {
  if (!failure) return null;
  return (
    <p
      role="status"
      data-testid="sms-delivery-notice"
      className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200"
    >
      {smsDeliveryNoticeText(failure, { latestEmailDelivered })}
    </p>
  );
}
