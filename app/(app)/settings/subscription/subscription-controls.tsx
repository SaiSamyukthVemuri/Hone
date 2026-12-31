"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { ChargeConsentBox } from "@/components/billing/charge-consent";
import { costsMore, PLAN_CHANGE_DETAILS, planChangeConsentLabel, planChangeConsentValue } from "@/lib/subscriptions/charge-consent";
import { planPriceLabel, PLANS, PLAN_KEYS, teamAllowance, type PlanKey } from "@/lib/subscriptions/plans";
import type { SoloImpact } from "@/lib/subscriptions/owner-billing";
import { changeSubscription } from "./actions";

function Confirm({ cancel, disabled, label }: { cancel: boolean; disabled: boolean; label: string }) {
  const { pending } = useFormStatus();
  return <Button variant={cancel ? "danger" : "primary"} type="submit" pending={pending} disabled={disabled}>{label}</Button>;
}

export function SubscriptionControls({ kind, studioId, studioName, current, version, soloImpact, proposed, periodEnd, owed, monthly }: {
  kind: "tier" | "cancel"; studioId: string; studioName: string; current: PlanKey; version: string | null; soloImpact: SoloImpact | null;
  periodEnd?: string | null;
  owed?: boolean;
  monthly?: number;
  proposed?: PlanKey | null;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState(current);
  useEffect(() => {
    if (kind !== "tier" || !proposed || proposed === current) return;
    setSelected(proposed);
    dialog.current?.showModal();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const title = useId();
  const cancel = kind === "cancel";
  const currentRate = monthly === undefined ? "Rate unavailable" : planPriceLabel(current, monthly);
  const downgrading = !cancel && current === "studio" && selected === "solo";
  const affectsTeam = downgrading && soloImpact && (soloImpact.members.length > 0 || soloImpact.invitations.length > 0);
  const changing = !cancel && selected !== current;
  const consent = changing && periodEnd
    ? { value: planChangeConsentValue(selected, periodEnd), label: planChangeConsentLabel(current, selected, periodEnd) } : null;
  const confirmLabel = cancel ? "Cancel at end of billing period" : affectsTeam ? "Remove team access and switch to Solo" : "Switch to " + PLANS[selected].label;
  return <div>
    <Button size="sm" variant={cancel ? "danger" : undefined} onClick={() => { setSelected(current); dialog.current?.showModal(); }}>{cancel ? "Cancel subscription" : "Change tier"}</Button>
    <dialog ref={dialog} aria-labelledby={title}
      className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%_-_2rem)] max-w-md overflow-auto rounded-xl border border-line bg-surface p-5 text-fg shadow-xl backdrop:bg-black/40 sm:p-6">
      <form onSubmit={() => dialog.current?.close()} action={changeSubscription.bind(null, studioId, version)} className="space-y-5">
        <div className="space-y-2"><h3 id={title} className="text-lg font-semibold">{cancel ? "Cancel at the end of this billing period?" : "Change tier"}</h3>
          <p className="text-sm text-fg-muted">{cancel
            ? (owed ? "Your subscription ends " + (periodEnd ? "on " + periodEnd : "at the end of the current billing period")
              : studioName + " keeps full access for your whole team until " + (periodEnd ?? "the end of the current billing period")) + ". No further renewals are charged, and you can undo the cancellation until then."
            : "Choose a monthly tier for " + studioName + ". Your owner account uses one practitioner seat."}</p></div>
        {cancel ? <><input type="hidden" name="target" value="cancel"/><input type="hidden" name="confirm" value="cancel-at-period-end"/></> :
          <fieldset className="space-y-2"><legend className="sr-only">Monthly tiers</legend>
            {PLAN_KEYS.map(key => {
              return <label key={key} className={'flex items-start gap-3 rounded-lg border p-3 ' + (selected === key ? 'border-fg bg-surface-sunken' : 'border-line')}>
                <input className="mt-1" name="target" value={key} type="radio" checked={selected === key} onChange={() => setSelected(key)}/>
                <span className="min-w-0 flex-1 text-sm"><span className="flex flex-wrap items-baseline justify-between gap-x-3"><strong>{PLANS[key].label}{key === current && ", current"}</strong><span>{key === current ? currentRate : planPriceLabel(key)}</span></span>
                <span className="mt-1 block text-fg-muted">{teamAllowance(key)}</span>
                </span>
              </label>;
            })}
          </fieldset>}
        {!cancel && current === "studio" && <div data-solo-impact="" hidden={!downgrading} aria-live="polite" className="space-y-2 rounded-lg border border-line p-3 text-sm">
          {soloImpact ? <>
            <input type="hidden" name="teamVersion" value={soloImpact.version}/>
            <p><strong>{soloImpact.owner}</strong> keeps the owner seat and full studio access.</p>
            {soloImpact.members.length > 0 && <div><p className="font-medium">Will lose access to this studio</p>
              <ul className="list-disc pl-5">{soloImpact.members.map((member, i) => <li key={i}>{member.name}, {member.role}</li>)}</ul></div>}
            {soloImpact.invitations.length > 0 && <div><p className="font-medium">Invitations Hone will revoke</p>
              <ul className="list-disc break-all pl-5">{soloImpact.invitations.map(email => <li key={email}>{email}</li>)}</ul></div>}
            {soloImpact.members.length + soloImpact.invitations.length === 0 ? <p>There are no other active members or pending invitations.</p> :
              <p>Hone makes these changes automatically when the switch succeeds. Existing appointments and charts stay in the studio.</p>}
            {!soloImpact.can_confirm && <p>Only the subscription owner can confirm this change.</p>}
          </> : <p>Refresh this page to load the team affected by this change.</p>}
        </div>}
        {changing && !consent && <p role="alert" className="text-sm">We couldn’t load your renewal date. Refresh this page before you change your tier.</p>}
        {consent && (costsMore(current, selected) ? <ChargeConsentBox {...consent} details={PLAN_CHANGE_DETAILS}/> : <div className="space-y-2 text-sm">
          <input type="hidden" name="charge_consent" value={consent.value}/>
          <p className="font-medium">{consent.label}</p>
          <p>{PLAN_CHANGE_DETAILS}</p>
        </div>)}
        <p className="text-sm text-fg-muted">{cancel ? "After the subscription ends, new bookings and new charts stop. You can still view, edit and export your records, chart visits booked before then, and download invoices." : "Seat limits change when the tier switch succeeds."}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={() => dialog.current?.close()}>{cancel ? "Keep subscription" : "Back"}</Button>
          <Confirm cancel={cancel} disabled={(!cancel && (!changing || !periodEnd)) || (downgrading && !soloImpact?.can_confirm)} label={confirmLabel}/>
        </div>
      </form>
    </dialog>
  </div>;
}
