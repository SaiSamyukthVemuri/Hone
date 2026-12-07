import { verifyPortalMagicLinkAction } from "./actions";
import { ContinueButton } from "./ContinueButton";

// Continue-to-portal form. Server-rendered <form> bound directly to
// the server action so the POST stays same-origin protected by the
// Next.js framework. The raw token is passed as a hidden input; it
// never reaches client-side JS state and the form submit goes to
// the same /portal/verify/<token> URL (the action runs there).
export function ContinueToPortalForm({ token }: { token: string }) {
  return (
    <form action={verifyPortalMagicLinkAction} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      <ContinueButton />
    </form>
  );
}
