import { TEXTS_BEING_PREPARED } from "@/lib/sms/new-studio-texts";

export function TextsBeingPrepared() {
  return (
    <div data-testid="texts-being-prepared" className="flex flex-col gap-1 rounded-lg border border-neutral-200 p-4 text-sm dark:border-neutral-800">
      <p>{TEXTS_BEING_PREPARED}</p>
      <p className="text-neutral-500">Emails to your clients are not affected.</p>
    </div>
  );
}
