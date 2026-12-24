import { ErrorState } from "@/components/ui/feedback-state";

export function CancelledNotice({ clientEmailUnconfirmed }: { clientEmailUnconfirmed: boolean }) {
  if (clientEmailUnconfirmed) {
    return (
      <ErrorState
        title="Appointment cancelled, but the email to the client was not confirmed."
        description="Tell the client another way."
      />
    );
  }
  return (
    <p
      role="status"
      className="rounded-md border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200"
    >
      Appointment cancelled.
    </p>
  );
}
