import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import type { SetupPath } from "@/lib/sms/setup-consent";
import type { Refusal } from "@/lib/sms/texting-setup-view";
import { TWILIO_HELP_URL, twilioGuidanceUrl } from "@/lib/sms/toll-free-rejections";
import { SetupProgress, StepCheck } from "./SetupProgress";
import { StepHeading } from "./StepHeading";

export function RequestSubmitted({ path, corrected = false }: { path: SetupPath; corrected?: boolean }) {
  const byTwilio = path === "toll_free";
  return (
    <Card as="section" data-testid="request-submitted" className="flex gap-3">
      <span className="mt-0.5"><StepCheck /></span>
      <div role="status" className="flex flex-col gap-1 text-sm">
        <StepHeading>{byTwilio ? "Your request is being reviewed" : "Request submitted"}</StepHeading>
        {byTwilio ? (
          <>
            {corrected ? <p>Your corrected details were sent.</p> : null}
            <p>Twilio, our messaging provider, is reviewing your application.</p>
            <p>Reviews typically take 3–5 business days.</p>
            <p>We&apos;ll notify you when your number is approved or if additional information is required.</p>
            <p className="text-fg-muted">Hone cannot guarantee approval or control review timelines.</p>
          </>
        ) : (
          <p>We&apos;ll notify you when texting is ready.</p>
        )}
      </div>
    </Card>
  );
}

const NOTICE_BOX = "flex flex-col gap-1 rounded-md bg-warning-surface px-3 py-2 text-sm text-warning-fg";

export function ChangesNeeded({ reason }: { reason: string | null }) {
  return (
    <div role="status" data-testid="changes-needed" className={NOTICE_BOX}>
      <p className="font-medium">Changes needed</p>
      <p>{reason ?? "Contact Hone support for help."}</p>
    </div>
  );
}

function Reasons({ reasons }: { reasons: Refusal["summary"]["reasons"] }) {
  if (reasons.length === 1) return <p>{reasons[0]!.text}</p>;
  return (
    <ul className="flex list-disc flex-col gap-1 pl-5">
      {reasons.map(({ codes, text }) => <li key={codes[0]}>{text}</li>)}
    </ul>
  );
}

function timing({ correction }: Refusal, sendBy: string | null): string | null {
  if (correction.kind === "late") return "The seven days for a faster review have passed. You can still send your changes. Twilio reviews them in the normal order.";
  return sendBy ? `Send your changes by ${sendBy} to keep your place in the faster review.` : null;
}

export function CarrierCorrection({ refusal, sendBy }: { refusal: Refusal; sendBy: string | null }) {
  const { reasons, codes, unexplained, honePages } = refusal.summary;
  const when = timing(refusal, sendBy);
  return (
    <div role="status" data-testid="changes-needed" className={NOTICE_BOX}>
      <p className="font-medium">Changes needed</p>
      <p>Twilio, our messaging provider, needs additional information before approving your number.</p>
      <p className="mt-1 font-medium">What needs correcting</p>
      {reasons.length > 0 ? <Reasons reasons={reasons} /> : null}
      {unexplained ? <p>{codes.length === 0 ? "Twilio did not say which detail to correct. Hone has been told." : "Twilio gave a reason Hone can't explain yet. Hone has been told."}</p> : null}
      {honePages ? <p>Hone looks after your booking page and automatic replies. If the change is needed there, Hone has been told.</p> : null}
      {when ? <p>{when}</p> : null}
    </div>
  );
}

const outside = cx("inline-flex min-h-11 items-center rounded-md underline underline-offset-4 pointer-fine:min-h-8", FOCUS_RING);

function OutsideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className={outside} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span aria-hidden="true" className="ml-1">↗</span>
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function TwilioGuidance({ codes }: { codes: readonly number[] }) {
  const [only, ...more] = codes;
  if (only === undefined) return null;
  if (more.length === 0) return <OutsideLink href={twilioGuidanceUrl(only)}>View Twilio&apos;s guidance</OutsideLink>;
  return (
    <p className="flex flex-wrap items-center gap-x-3 text-sm">
      <span>View Twilio&apos;s guidance:</span>
      {codes.map((code) => <OutsideLink key={code} href={twilioGuidanceUrl(code)}>{code}</OutsideLink>)}
    </p>
  );
}

export function DecidedByTwilio({ codes }: { codes: readonly number[] }) {
  return (
    <div className="flex flex-col gap-1 text-sm text-fg-muted">
      <p className="max-w-prose">Verification decisions and review timelines are managed by Twilio. Hone cannot override these decisions.</p>
      <p className="flex flex-wrap items-center gap-x-3 text-xs">
        {codes.length > 0 ? <span>{codes.length === 1 ? "Code" : "Codes"} {codes.join(", ")}</span> : null}
        <OutsideLink href={TWILIO_HELP_URL}>Twilio help</OutsideLink>
      </p>
    </div>
  );
}

export function NotApprovedYet({ refusal }: { refusal: Refusal }) {
  const { reasons, guidance, codes } = refusal.summary;
  return (
    <>
      <SetupProgress step={3} />
      <Card as="section" data-testid="not-approved" className="flex flex-col gap-4">
        <StepHeading>Your number isn&apos;t approved yet</StepHeading>
        <div role="status" className={NOTICE_BOX}>
          <p>Twilio, our messaging provider, did not approve this request.</p>
          {reasons.length > 0 ? <Reasons reasons={reasons} /> : null}
          <p>You can&apos;t correct this here. Hone has been told and is looking into it. We&apos;ll notify you when there is a next step.</p>
          <p>Email reminders still go out.</p>
        </div>
        {guidance.length > 0 ? <div><TwilioGuidance codes={guidance} /></div> : null}
        <DecidedByTwilio codes={codes} />
      </Card>
    </>
  );
}
