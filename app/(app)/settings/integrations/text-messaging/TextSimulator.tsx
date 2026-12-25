"use client";

import { useEffect, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import {
  checkStopReachAction,
  inviteNextWaitlistPersonAction,
  openSimulatedConsentAction,
  sendSimulatedTextAction,
  simulateDeliveryAction,
  simulateMissedReplyAction,
  simulateReplyAction,
} from "./simulator-actions";
import { SIMULATED_TEXT_LABELS, SIMULATOR_CANCELLATION_NOTE, type SimulatedDelivery, type SimulatedTextKind, type SimulatorResult } from "./simulator-copy";

export type SimulatorVisit = { id: string; label: string };

// Constraint: kept per appointment in this tab only, so a reload can still answer the last text sent.
const receiptKey = (visitId: string) => `hone-simulated-text:${visitId}`;
function savedReceipt(visitId: string): string | null {
  try {
    return window.sessionStorage.getItem(receiptKey(visitId));
  } catch {
    return null;
  }
}
function saveReceipt(visitId: string, receipt: string | null) {
  try {
    if (receipt) window.sessionStorage.setItem(receiptKey(visitId), receipt);
    else window.sessionStorage.removeItem(receiptKey(visitId));
  } catch {
    return;
  }
}

export function TextSimulator({ visits }: { visits: SimulatorVisit[] }) {
  const [visitId, setVisitId] = useState(visits[0]?.id ?? "");
  const [kind, setKind] = useState<SimulatedTextKind>("confirmation");
  const [receipt, setReceipt] = useState<string | null>(null);
  const [result, setResult] = useState<SimulatorResult | null>(null);
  const [pending, start] = useTransition();
  useEffect(() => setReceipt(savedReceipt(visitId)), [visitId]);
  const keep = (next: string | null) => {
    saveReceipt(visitId, next);
    setReceipt(next);
  };
  const run = (action: () => Promise<SimulatorResult>) =>
    start(async () => {
      const out = await action();
      setResult(out);
      if (out.receipt) keep(out.receipt);
    });
  const report = (delivery: SimulatedDelivery) =>
    start(async () => {
      if (!receipt) return;
      const out = await simulateDeliveryAction(receipt, delivery);
      setResult(out);
      if (out.ok) keep(null);
    });
  const choose = (id: string) => {
    setVisitId(id);
    setResult(null);
  };

  return (
    <section data-testid="text-simulator" className="flex flex-col gap-5 rounded-lg border border-line p-5">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-semibold">Text simulator</h3>
        <p className="text-sm">Test studio only. These steps run Hone&apos;s real checks and records, but no real text is sent.</p>
      </div>
      {visits.length === 0 ? (
        <p className="text-sm">Book an upcoming appointment for a client with a mobile number, then come back here.</p>
      ) : (
        <>
          <FieldLabel label="Appointment">
            <select className={fieldControlClass()} value={visitId} disabled={pending} onChange={(e) => choose(e.target.value)}>
              {visits.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
            </select>
          </FieldLabel>
          <div className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">1. Client agreement</h4>
            <div><Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => openSimulatedConsentAction(visitId))}>Get the client&apos;s agreement page</Button></div>
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">2. Send a text</h4>
            <FieldLabel label="Text">
              <select className={fieldControlClass()} value={kind} disabled={pending} onChange={(e) => setKind(e.target.value as SimulatedTextKind)}>
                {Object.entries(SIMULATED_TEXT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </FieldLabel>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={pending} onClick={() => run(() => sendSimulatedTextAction({ appointmentId: visitId, kind, carrier: "accepts" }))}>Send simulated text</Button>
              <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => sendSimulatedTextAction({ appointmentId: visitId, kind, carrier: "unreachable" }))}>Fail this send</Button>
            </div>
            <p className="text-sm">Fail a send, then send it to see the retry. Send it again to see the duplicate refused.</p>
            <p className="text-sm">{SIMULATOR_CANCELLATION_NOTE}</p>
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">3. Delivery report</h4>
            {receipt ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" disabled={pending} onClick={() => report("delivered")}>Delivered</Button>
                <Button type="button" variant="secondary" disabled={pending} onClick={() => report("undelivered")}>Not delivered</Button>
                <Button type="button" variant="secondary" disabled={pending} onClick={() => report("carrier_blocked")}>Blocked by carrier</Button>
              </div>
            ) : <p className="text-sm">Send a simulated text first. Each text takes one delivery report.</p>}
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">4. Client reply</h4>
            <div className="flex flex-wrap gap-2">
              {(["STOP", "START", "HELP"] as const).map((reply) => (
                <Button key={reply} type="button" variant="secondary" disabled={pending} onClick={() => run(() => simulateReplyAction(visitId, reply))}>Reply {reply}</Button>
              ))}
              <Button type="button" variant="secondary" disabled={pending} onClick={() => run(() => checkStopReachAction(visitId))}>Check another studio after STOP</Button>
            </div>
            <p className="text-sm">A text Hone missed (your own number only)</p>
            <div className="flex flex-wrap gap-2">
              {(["STOP", "START"] as const).map((reply) => (
                <Button key={reply} type="button" variant="secondary" disabled={pending} onClick={() => run(() => simulateMissedReplyAction(visitId, reply))}>Miss a {reply}, then recover it</Button>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <h4 className="text-sm font-medium">5. Waitlist invitation</h4>
            <div><Button type="button" variant="secondary" disabled={pending} onClick={() => run(inviteNextWaitlistPersonAction)}>Invite the next person on your waitlist</Button></div>
          </div>
          <div role="status" className="flex flex-col gap-2 text-sm">
            {result ? <p>{result.message}</p> : null}
            {result?.account ? <p>{result.account.owner === "hone" ? `Twilio account used: this studio's own, ending ${result.account.accountSid.slice(-4)}.` : "Twilio account used: the older one, which holds the shared number."}</p> : null}
            {result?.body ? <p className="whitespace-pre-wrap break-words rounded-md border border-line p-3">{result.body}</p> : null}
            {result?.note ? <p>{result.note}</p> : null}
            {result?.consentPath ? <a className="underline" href={result.consentPath} target="_blank" rel="noreferrer">Open the client&apos;s agreement page</a> : null}
          </div>
        </>
      )}
    </section>
  );
}
