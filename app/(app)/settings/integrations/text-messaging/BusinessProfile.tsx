"use client";

import { SyntheticVerification } from "./SyntheticVerification";
import dynamic from "next/dynamic";
import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { refreshCustomerProfileAction, startCustomerProfileAction } from "./actions";
import { hasVerificationDocument, subscribeToNothing, verificationPath } from "./verification-document";

const TwilioComplianceEmbed = dynamic(
  () => import("@twilio/twilio-compliance-embed-react").then((m) => m.TwilioComplianceEmbed),
  { ssr: false },
);

type Session = { sessionId: string; sessionToken: string };

export function BusinessProfile({ statusLine, canSubmit, simulatedPending = false }: { statusLine: string; canSubmit: boolean; simulatedPending?: boolean }) {
  const router = useRouter();
  const direct = useSyncExternalStore(subscribeToNothing, hasVerificationDocument, () => true);
  const [session, setSession] = useState<Session | "synthetic" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const refresh = () =>
    start(async () => {
      await refreshCustomerProfileAction();
      router.refresh();
    });

  if (session === "synthetic" || simulatedPending) {
    return <SyntheticVerification title="Business profile" form="business_profile" recorded={simulatedPending ? "Pending" : "Draft"} close={simulatedPending ? undefined : () => setSession(null)} />;
  }
  if (session) {
    return (
      <div data-testid="business-profile-form" className="flex flex-col gap-3 rounded-lg border border-line p-5">
        <TwilioComplianceEmbed
          sessionId={session.sessionId}
          sessionToken={session.sessionToken}
          iframeTitle="Business profile"
          frameWidth="100%"
          onComplete={() => {
            setSession(null);
            setMessage("Business profile submitted. It is now being reviewed, and this page shows the answer.");
            refresh();
          }}
          onCancel={() => setSession(null)}
          onError={() => {
            setSession(null);
            setMessage("The business profile form closed with an error. Nothing was submitted. Try again in a few minutes.");
          }}
        />
      </div>
    );
  }

  return (
    <div data-testid="business-profile" className="flex flex-col gap-3 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">Business profile (registered businesses)</h3>
      <p className="text-sm">
        A registered business can verify its business details once, here in Hone. Once they are approved, Hone uses
        them for your toll-free verification. Sole proprietors skip this step.
      </p>
      <p className="text-sm" role="status">{statusLine}</p>
      <div className="flex flex-wrap gap-2">
        {canSubmit && !direct ? (
          <a className="inline-flex min-h-[44px] items-center underline" href={verificationPath}>Open the secure verification page</a>
        ) : canSubmit ? (
          <Button
            type="button"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const out = await startCustomerProfileAction();
                if (out.ok) {
                  setMessage(null);
                  setSession("synthetic" in out ? "synthetic" : { sessionId: out.sessionId, sessionToken: out.sessionToken });
                } else {
                  setMessage(out.message);
                }
              })
            }
          >
            Open the business profile form
          </Button>
        ) : null}
        <Button type="button" variant="secondary" disabled={pending} onClick={refresh}>
          Check for an answer now
        </Button>
      </div>
      {message ? <p role="status" className="text-sm">{message}</p> : null}
    </div>
  );
}
