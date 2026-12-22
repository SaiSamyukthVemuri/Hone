import { Card } from "@/components/ui/card";
import type { SetupPath } from "@/lib/sms/setup-consent";
import { StepCheck } from "./SetupProgress";
import { StepHeading } from "./StepHeading";

export function RequestSubmitted({ path }: { path: SetupPath }) {
  return (
    <Card as="section" data-testid="request-submitted" className="flex gap-3">
      <span className="mt-0.5"><StepCheck /></span>
      <div role="status" className="flex flex-col gap-1 text-sm">
        <StepHeading>Request submitted</StepHeading>
        <p>We&apos;ll notify you when texting is ready.</p>
        {path === "toll_free" ? <p>Carrier reviews usually take 3 to 5 business days.</p> : null}
      </div>
    </Card>
  );
}

export function ChangesNeeded({ reason, support = false }: { reason: string | null; support?: boolean }) {
  return (
    <div role="status" data-testid="changes-needed" className="flex flex-col gap-1 rounded-md bg-warning-surface px-3 py-2 text-sm text-warning-fg">
      <p className="font-medium">Changes needed</p>
      {reason ? <p>{reason}</p> : null}
      {support || !reason ? <p>Contact Hone support for help.</p> : null}
    </div>
  );
}
