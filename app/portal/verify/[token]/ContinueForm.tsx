import { verifyPortalMagicLinkAction } from "./actions";
import { ContinueButton } from "./ContinueButton";

export function ContinueToPortalForm({ token }: { token: string }) {
  return (
    <form action={verifyPortalMagicLinkAction} className="flex flex-col gap-3">
      <input type="hidden" name="token" value={token} />
      <ContinueButton />
    </form>
  );
}
