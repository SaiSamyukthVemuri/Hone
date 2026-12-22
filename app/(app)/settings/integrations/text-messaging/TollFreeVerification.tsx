"use client";

import { SyntheticVerification } from "./SyntheticVerification";
import dynamic from "next/dynamic";
import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { refreshTollFreeVerificationAction, startTollFreeVerificationAction } from "./actions";
import { hasVerificationDocument, subscribeToNothing, verificationPath } from "./verification-document";

const TwilioComplianceEmbed = dynamic(
  () => import("@twilio/twilio-compliance-embed-react").then((m) => m.TwilioComplianceEmbed),
  { ssr: false },
);

type Session = { sessionId: string; sessionToken: string };


const PATHWAYS = [
  { value: "sole_proprietor", label: "I work for myself (sole proprietor)" },
  { value: "business", label: "My studio is a registered business" },
] as const;

export function TollFreeVerification({ canSubmit, simulatedPending = false }: { canSubmit: boolean; simulatedPending?: boolean }) {
  const router = useRouter();
  const direct = useSyncExternalStore(subscribeToNothing, hasVerificationDocument, () => true);
  const [pathway, setPathway] = useState<string>("");
  const [session, setSession] = useState<Session | "synthetic" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const refresh = () =>
    start(async () => {
      await refreshTollFreeVerificationAction();
      router.refresh();
    });

  if (session === "synthetic" || simulatedPending) {
    return <SyntheticVerification title="Toll-free verification" form="number" recorded={simulatedPending ? "Pending" : "Draft"} close={simulatedPending ? undefined : () => setSession(null)} />;
  }
  if (session) {
    return (
      <div data-testid="toll-free-verification-form" className="flex flex-col gap-3 rounded-lg border border-line p-5">
        <TwilioComplianceEmbed
          sessionId={session.sessionId}
          sessionToken={session.sessionToken}
          iframeTitle="Toll-free number verification"
          frameWidth="100%"
          onComplete={() => {
            setSession(null);
            setMessage("Verification submitted. The carrier usually answers within a few business days; this page shows its answer.");
            refresh();
          }}
          onCancel={() => setSession(null)}
          onError={() => {
            setSession(null);
            setMessage("The verification form closed with an error. Nothing was submitted. Try again in a few minutes.");
          }}
        />
      </div>
    );
  }

  return (
    <div data-testid="toll-free-verification" className="flex flex-col gap-4 rounded-lg border border-line p-5">
      <h3 className="text-sm font-semibold">Verify the toll-free number</h3>
      {canSubmit && !direct ? (
        <a className="inline-flex min-h-[44px] items-center underline" href={verificationPath}>Open the secure verification page</a>
      ) : canSubmit ? (
        <>
          <p className="text-sm">
            Carriers approve a toll-free number before it can text clients. Answer a few questions about your studio here; Hone
            sends them to the carrier. You do not need to open an account anywhere else.
          </p>
          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">How does your studio operate?</legend>
            <p className="text-xs">
              Why we ask: carriers check a sole proprietor and a registered business differently, so this opens the right form.
              Either way Hone pays for the number and its verification.
            </p>
            {PATHWAYS.map((p) => (
              <label key={p.value} className="flex min-h-[44px] items-center gap-3 text-sm">
                <input type="radio" className="size-4 shrink-0" name="pathway" value={p.value} checked={pathway === p.value} onChange={() => setPathway(p.value)} />
                {p.label}
              </label>
            ))}
          </fieldset>
          <div>
            <Button
              type="button"
              disabled={pending || pathway === ""}
              onClick={() =>
                start(async () => {
                  const out = await startTollFreeVerificationAction(pathway);
                  if (out.ok) {
                    setMessage(null);
                    setSession("synthetic" in out ? "synthetic" : { sessionId: out.sessionId, sessionToken: out.sessionToken });
                  } else {
                    setMessage(out.message);
                  }
                })
              }
            >
              Open the verification form
            </Button>
          </div>
        </>
      ) : null}
      <div>
        <Button type="button" variant="secondary" disabled={pending} onClick={refresh}>
          Check the carrier&apos;s answer now
        </Button>
      </div>
      {message ? <p role="status" className="text-sm">{message}</p> : null}
    </div>
  );
}
