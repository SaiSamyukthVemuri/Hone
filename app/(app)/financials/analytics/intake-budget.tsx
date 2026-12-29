"use client";

import { useState } from "react";
import { FieldLabel, fieldControlClass } from "@/components/ui/field";
import { intakePlan, type IntakeEvidence } from "@/lib/business-analytics/intake-plan";
import type { CapacityEstimate } from "@/lib/waitlist/consultation-capacity";

const hours = (minutes: number) => Math.round(minutes / 6) / 10;

export function IntakeBudget({ evidence, capacity, waiting }: {
  evidence: IntakeEvidence; capacity: CapacityEstimate; waiting: number;
}) {
  const [budget, setBudget] = useState("");
  const [target, setTarget] = useState("90");
  const plan = intakePlan(evidence, capacity, waiting, Number(budget), Number(target));
  return <div className="space-y-3">
    <p className="text-sm text-fg-muted">Allow {evidence.minutesPerStart} minutes per new client, including repeat visits. Include booked treatment time in the total. Exclude consultations and breaks.</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <FieldLabel label="Treatment hours over 28 days">
        <input className={fieldControlClass()} type="number" min="0.1" max="5000" step="any" inputMode="decimal" value={budget} onChange={e => setBudget(e.target.value)} />
      </FieldLabel>
      <FieldLabel label="Target occupancy (%)">
        <input className={fieldControlClass()} type="number" min="1" max="100" inputMode="numeric" value={target} onChange={e => setTarget(e.target.value)} />
      </FieldLabel>
    </div>
    <div role="status" className="space-y-2 rounded-lg bg-surface-sunken p-4 text-sm tabular-nums">
      {!plan ? <p>Enter 0.1 to 5,000 hours and a whole percentage from 1 to 100.</p> : <>
        <p className="text-lg font-semibold tracking-tight">{plan.offers ? `Up to ${plan.offers} ${plan.offers === 1 ? "person" : "people"} to review` : "No additional invitations this round"}</p>
        <p>{hours(plan.reserved)} of {hours(plan.budget)} target hours set aside for existing demand and outstanding invitations. {plan.shortfall > 0 ? `This exceeds the target by ${hours(plan.shortfall)} hours.` : `Room for ${plan.starts} additional treatment starts.`}</p>
        <p>{capacity.open} invitations available · {waiting} waiting</p>
        {plan.starts > 0 && <p>To reach the target over several rounds, plan for about {plan.consults} completed consultations.{plan.prospects !== null && ` That could take about ${plan.prospects} people on the waitlist if every uncancelled booking is attended.`}</p>}
      </>}
    </div>
    <p className="text-xs text-fg-muted">Check appointment lengths and matching times before inviting. This estimate pools treatment hours across the team. It reserves no time and sends no messages.</p>
  </div>;
}
