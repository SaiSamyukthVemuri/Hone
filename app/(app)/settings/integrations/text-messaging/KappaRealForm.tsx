"use client";

import dynamic from "next/dynamic";
import { useId, useState, useSyncExternalStore, useTransition } from "react";
import { Button, buttonClasses } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { formatPhoneForDisplay } from "@/lib/waitlist/reply-contact-pure";
import type { RealAccount } from "@/lib/sms/kappa-real-form";
import { openRealFormAction, readRealAccountAction, type OpenedRealForm } from "./kappa-real-form-actions";
import { hasVerificationDocument, subscribeToNothing, verificationPath } from "./verification-document";

const TwilioComplianceEmbed = dynamic(
  () => import("@twilio/twilio-compliance-embed-react").then((m) => m.TwilioComplianceEmbed),
  { ssr: false },
);

export type RealFormNotice = { kind: "incomplete"; names: string[] } | { kind: "same_account" } | { kind: "ready" };
type Session = Extract<OpenedRealForm, { ok: true }>;

export function KappaRealForm({ state }: { state: RealFormNotice }) {
  const titleId = useId();
  const direct = useSyncExternalStore(subscribeToNothing, hasVerificationDocument, () => true);
  const [account, setAccount] = useState<RealAccount | null>(null);
  const [open, setOpen] = useState<Session | null>(null);
  const [drawn, setDrawn] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const check = () =>
    start(async () => {
      const out = await readRealAccountAction();
      setAccount(out.ok ? out.account : null);
      setMessage(out.ok ? null : out.message);
    });
  const openForm = (form: "profile" | { tollFreeNumber: string }) =>
    start(async () => {
      const out = await openRealFormAction(form);
      setMessage(out.ok ? null : out.message);
      setDrawn(false);
      setOpen(out.ok ? out : null);
    });
  const close = (text: string) => {
    setOpen(null);
    setMessage(text);
  };

  return (
    <Card as="section" aria-labelledby={titleId} data-testid="kappa-real-form" className="flex flex-col gap-4 text-sm">
      <h3 id={titleId} className="font-semibold">Twilio&apos;s real form</h3>
      <p>
        <strong>This is Twilio&apos;s real form on Hone&apos;s real US account. Look, but do not press Submit.</strong> Opening it leaves an unfinished draft at Twilio.
      </p>
      {state.kind === "incomplete" ? <p role="status">Missing or wrong in Vercel: {state.names.join(", ")}.</p> : null}
      {state.kind === "same_account" ? <p role="status">Stopped: the US account id is the Canadian one.</p> : null}
      {state.kind === "ready" && !direct ? (
        <a className={buttonClasses({ className: "inline-flex items-center self-start" })} href={verificationPath}>Load this page again to open the form</a>
      ) : null}
      {state.kind === "ready" && direct && !open ? (
        <>
          {account ? <AccountFacts account={account} /> : null}
          <div className="flex flex-wrap gap-2">
            {account ? (
              <>
                <Button pending={pending} busyLabel="Opening…" onClick={() => openForm("profile")}>Open the business profile form</Button>
                {account.tollFreeNumbers.map((phone) => (
                  <Button key={phone} disabled={pending} onClick={() => openForm({ tollFreeNumber: phone })}>Open the toll-free form for {formatPhoneForDisplay(phone)}</Button>
                ))}
              </>
            ) : (
              <Button pending={pending} busyLabel="Checking…" onClick={check}>Check the US account</Button>
            )}
          </div>
        </>
      ) : null}
      {open ? (
        <>
          <p role="status">{drawn ? "Twilio's form is open." : "Waiting for Twilio's form…"} You can open it {open.left} more times.</p>
          <TwilioComplianceEmbed
            sessionId={open.sessionId}
            sessionToken={open.sessionToken}
            iframeTitle="Twilio's real form"
            frameWidth="100%"
            onReady={() => setDrawn(true)}
            onComplete={() => close("Twilio says the form was completed. Tell Hone's team now.")}
            onCancel={() => close("The form is closed. Nothing was submitted.")}
            onError={(error) => close(`Twilio's form stopped with error ${error.code}.`)}
          />
          <Button className="self-start" onClick={() => close("The form is closed.")}>Close the form</Button>
        </>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </Card>
  );
}

function AccountFacts({ account }: { account: RealAccount }) {
  return (
    <ul className="list-disc pl-5">
      <li>Account: {account.name || "no name"}{account.subaccount ? " (a subaccount)" : ""}</li>
      <li>Hone&apos;s business profile: {account.primaryProfile ?? "can't be read from this account"}</li>
      <li>Toll-free numbers: {account.tollFreeNumbers.length || "none, so the toll-free form can't open"}</li>
    </ul>
  );
}
