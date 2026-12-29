"use client";

import { useEffect, useRef, useState } from "react";

import { AheadAmount, AheadBars, nothingBooked } from "@/components/projected-revenue/ahead-card";
import { PendingLink } from "@/components/pending-link";
import { Button } from "@/components/ui/button";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import type { AheadCover, AheadView } from "@/lib/finance/booked-ahead-view";

import { showProjectedRevenueAction } from "./projected-revenue-action";

type State = { kind: "covered" | "loading" | "failed" } | { kind: "shown"; view: Extract<AheadView, { ok: true }> };

// Constraint: clients can see this screen, so no amount reaches the browser before the owner presses Show.
export function ProjectedRevenue({ studioId, cover }: { studioId: string; cover: AheadCover | null }) {
  const [state, setState] = useState<State>({ kind: "covered" });
  const turn = useRef(0);
  const show = async () => {
    const mine = ++turn.current;
    setState({ kind: "loading" });
    const view = await showProjectedRevenueAction(studioId).catch(() => null);
    if (mine === turn.current) setState(view?.ok ? { kind: "shown", view } : { kind: "failed" });
  };
  const hide = () => {
    turn.current += 1;
    setState({ kind: "covered" });
  };
  useEffect(() => {
    window.addEventListener("pagehide", hide);
    return () => window.removeEventListener("pagehide", hide);
  }, []);
  const shown = state.kind === "shown" ? state.view : null;
  const facts = shown ?? cover;
  const empty = facts?.visits === 0;
  return (
    <section
      data-testid="dashboard-projected-revenue"
      aria-label="Projected revenue"
      className="mt-3 grid min-h-[76px] items-center gap-x-7 gap-y-2 rounded-xl border border-line bg-surface px-4 py-2.5 max-sm:grid-cols-[auto_minmax(0,1fr)] max-sm:gap-x-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] lg:grid-cols-[auto_auto_minmax(0,1fr)_auto]"
    >
      <div className="text-[13px]/[19px]">
        <h2 className="text-sm font-medium">Projected revenue</h2>
        <p className="text-fg-muted">Next week{facts && `, ${facts.range}`}</p>
      </div>
      <div className="text-[13px]/[19px] max-sm:text-right">
        {empty ? <p>{nothingBooked(facts.hours)}</p> : (
          <>
            {shown ? <AheadAmount view={shown} /> : <p className="text-2xl/[30px] font-medium tracking-tight"><span aria-hidden="true">$ ••••</span><span className="sr-only">Amount covered</span></p>}
            {facts && <p className="text-fg-muted">{facts.count}{"share" in facts.hours && `, ${facts.hours.share}% booked`}{shown && shown.noPrice > 0 && `, ${shown.noPrice} without a price`}</p>}
          </>
        )}
      </div>
      <div className="min-w-0 max-lg:col-span-full max-lg:row-start-2 lg:w-full lg:max-w-[380px] lg:justify-self-end">
        {shown ? !empty && <AheadBars small days={shown.days} /> : !empty && (
          <p role={state.kind === "covered" ? undefined : "status"} className="text-[13px]/[19px] text-fg-muted lg:ml-auto lg:max-w-[220px]">
            {state.kind === "failed" ? "Could not load the amount just now. Try again." : state.kind === "loading" ? "Loading the amount…" : "Amounts are covered, because clients can see this screen."}
          </p>
        )}
      </div>
      <div className="flex items-center gap-3 max-sm:col-span-full sm:justify-self-end">
        {!empty && (shown ? <Button size="sm" onClick={hide}>Hide</Button> : <Button size="sm" pending={state.kind === "loading"} onClick={() => void show()}>Show</Button>)}
        <PendingLink href="/financials/overview" pendingLabel="Opening Overview…" className={cx("inline-flex min-h-[44px] items-center text-sm underline underline-offset-2", TEXT_LINK_FEEDBACK)}>Open</PendingLink>
      </div>
    </section>
  );
}
