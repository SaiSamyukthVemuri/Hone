"use client";

import { Fragment, startTransition, useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { signOut } from "@/app/(app)/dashboard/actions";
import { actionClass, FIELD, Tag } from "@/components/admin/kit";
import { FOCUS_RING, cx } from "@/components/ui/control-base";
import { countText } from "@/lib/admin/business/format";
import type { ControlKey, StudioPage } from "@/lib/admin/studio-page";
import {
  closeStudioAction, decideDeletionAction, pauseBillingAction, removeMemberAction, reopenStudioAction, requestDeletionAction, resumeBillingAction, tellOwnerAction, type ControlState,
} from "./control-actions";

type Action = (before: ControlState, form: FormData) => Promise<ControlState>;
type Props = { page: StudioPage; closeHref: string; act: (action: Action) => Action };
const LABEL = "block text-[0.9375rem] font-bold leading-6";
const HINT = "text-sm leading-6 text-fg-muted";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { timeZone: "America/Toronto", month: "long", day: "numeric", year: "numeric" });

const Consequence = ({ title, children }: { title: string; children: ReactNode }) => <div className="pt-4 first:pt-0"><dt className="text-base font-bold leading-6">{title}</dt><dd className="m-0 text-sm leading-6 text-fg-muted">{children}</dd></div>;

function Shell({ tag, title, children }: { tag: string; title: string; children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus({ preventScroll: window.matchMedia("(min-width: 1280px)").matches }); }, []);
  return <>
    <Tag tone="warning">{tag}</Tag>
    <h2 ref={heading} tabIndex={-1} className="scroll-mt-16 outline-hidden pb-4 pt-3.5 text-[1.375rem] font-bold leading-8 tracking-[-0.01em]">{title}</h2>
    {children}
  </>;
}

function Said({ state }: { state: ControlState }) {
  return <div role={state && !state.ok ? "alert" : "status"} id="control-said" className={cx("text-sm leading-6 empty:hidden", state && !state.ok ? "text-danger-fg" : "text-success-fg")}>{state?.message}</div>;
}

function Asked({ page, name, said, children }: { page: StudioPage; name: boolean; said: ControlState; children?: ReactNode }) {
  return (
    <div className="grid gap-4">
      <input type="hidden" name="studio" value={page.id} />
      {children}
      <label className={LABEL}>Reason
        <textarea name="reason" required maxLength={500} rows={2} aria-invalid={said?.field === "reason" || undefined} aria-describedby="control-said" className={cx(FIELD, "mt-1 block w-full py-2 font-normal")} />
      </label>
      {name ? <label className={LABEL}>Type {page.name} to confirm
        <input name="name" required autoComplete="off" aria-invalid={said?.field === "name" || undefined} aria-describedby="control-said" className={cx(FIELD, "mt-1 block h-11 w-full font-normal")} />
      </label> : null}
    </div>
  );
}

function Buttons({ closeHref, label, busy, pending, disabled, danger }: { closeHref: string; label: string; busy: string; pending: boolean; disabled?: boolean; danger?: boolean }) {
  return (
    <div className="flex flex-wrap gap-3">
      <Link href={closeHref} scroll={false} className={actionClass("light")}>Cancel</Link>
      <button type="submit" disabled={pending || disabled} className={cx(actionClass(danger ? "red" : "dark", "px-5"), "min-w-48 flex-1 disabled:cursor-default disabled:bg-surface-sunken disabled:text-fg-muted")}>{pending ? busy : label}</button>
    </div>
  );
}

function SignInAgain({ state }: { state: ControlState }) {
  return state?.signIn ? <form action={signOut} className="mt-3"><button type="submit" className={actionClass("light")}>Sign out now</button></form> : null;
}

function Form({ action, act, page, closeHref, name = false, label, busy, danger, disabled, children }: Props & { action: Action; name?: boolean; label: string; busy: string; danger?: boolean; disabled?: boolean; children?: ReactNode }) {
  const [state, run, pending] = useActionState<ControlState, FormData>(act(action), null);
  return <>
    <form action={run} className="grid gap-4">
      <Asked page={page} name={name} said={state}>{children}</Asked>
      <Said state={state} />
      <Buttons closeHref={closeHref} label={label} busy={busy} pending={pending} danger={danger} disabled={disabled} />
    </form>
    <SignInAgain state={state} />
  </>;
}

function Close({ kind, ...props }: Props & { kind: "suspended" | "archived" }) {
  const { page, closeHref, act } = props;
  const [billing, setBilling] = useState(page.impact?.subscriptionRuns ? "" : "none");
  const [asking, setAsking] = useState(false);
  const [state, run, pending] = useActionState<ControlState, FormData>(act(closeStudioAction), null);
  const archive = kind === "archived";
  const verb = archive ? "Archive" : "Suspend";
  if (!page.impact) return <Shell tag="Review only" title={`${verb} ${page.name}?`}><p role="alert" className="text-sm text-danger-fg">What this would touch could not be read. Load the page again before you decide.</p></Shell>;
  const { appointments, reminders, subscriptionRuns, unpaidInvoices, clients } = page.impact;
  const pausable = page.canPause && !page.pause;
  return (
    <Shell tag="Review only" title={`${verb} ${page.name}?`}>
      <dl className="m-0 border-b-2 border-line/70 pb-3.5">
        <Consequence title="Team access">End sessions and block sign-ins here.</Consequence>
        <Consequence title="Public booking">Stop new bookings. Keep {countText(appointments, "appointment")}.</Consequence>
        <Consequence title="Messages">{reminders > 0 ? `Hold ${countText(reminders, "scheduled reminder")} for review.` : "Send no reminders."}{reminders > 0 ? <span className={cx(HINT, "block")}>Reminders that are still due go out by themselves when the studio reopens.</span> : null}</Consequence>
        {archive ? null : <Consequence title="Owner">Gets one email about it. Clients get none.</Consequence>}
        {archive ? <Consequence title="Records">Keep {countText(clients, "client record")} and every setting. You can open the studio again.</Consequence> : null}
        {unpaidInvoices > 0 ? <Consequence title="Unpaid">{countText(unpaidInvoices, "invoice")} stays owed.</Consequence> : null}
      </dl>
      <form action={run} className="pt-3">
        <input type="hidden" name="kind" value={kind} />
        {subscriptionRuns ? (
          <fieldset className="m-0 border-0 p-0" aria-describedby={state?.field === "billing" ? "control-said" : undefined}>
            <legend className="pb-1 text-base font-bold leading-6">What should happen to billing?</legend>
            {([["pause", "Pause billing"], ["continue", `Continue at ${page.rate.value.replace(" / mo", "")} USD per month`]] as const).map(([value, label]) => (
              <label key={value} className={cx("flex min-h-[44px] items-center gap-2.5 text-[0.9375rem] sm:min-h-9", value === "pause" && !pausable ? "text-fg-muted" : "cursor-pointer")}>
                <input type="radio" name="billing" value={value} checked={billing === value} disabled={value === "pause" && !pausable} onChange={() => setBilling(value)} className={cx("size-[1.125rem] accent-[var(--color-accent)]", FOCUS_RING)} />{label}
                {value === "pause" && !pausable ? <span className="text-sm">{page.pause ? "Paused already" : "Test mode only"}</span> : null}
              </label>
            ))}
          </fieldset>
        ) : <><input type="hidden" name="billing" value="none" /><p className={HINT}>No subscription runs, so there is nothing to decide about billing.</p></>}
        {asking ? <div className="grid gap-4 pt-3">
          <Asked page={page} name said={state} /><Said state={state} />
          <Buttons closeHref={closeHref} label={archive ? "Archive studio" : "Suspend access"} busy={archive ? "Archiving…" : "Suspending…"} pending={pending} disabled={!billing} danger />
        </div> : <>
          <p className={cx(HINT, "pb-3 pt-3.5")}>Next, add a reason and confirm your identity.</p>
          <div className="flex flex-wrap gap-3">
            <Link href={closeHref} scroll={false} className={actionClass("light")}>Cancel</Link>
            <button type="button" disabled={!billing} onClick={() => setAsking(true)} className={cx(actionClass("dark", "px-5"), "min-w-48 flex-1 disabled:cursor-default disabled:bg-surface-sunken disabled:text-fg-muted")}>{billing ? "Continue" : "Choose billing to continue"}</button>
          </div>
        </>}
      </form>
      <SignInAgain state={state} />
    </Shell>
  );
}

function TellOwner({ page, act }: Props) {
  const [state, run, pending] = useActionState<ControlState, FormData>(act(tellOwnerAction), null);
  return (
    <form action={run} className="mb-4 grid justify-items-start gap-2 rounded-md bg-warning-surface px-3.5 py-3 text-sm leading-6 text-warning-fg">
      <input type="hidden" name="studio" value={page.id} /><input type="hidden" name="closure" value={page.closure!.id} />
      <p><strong>The owner has no email about the suspension.</strong> Something stopped before it was written.</p>
      <Said state={state} />
      <button type="submit" disabled={pending} className={cx(actionClass("light"), "disabled:opacity-60")}>{pending ? "Sending…" : "Send the email"}</button>
    </form>
  );
}

function Closed(props: Props) {
  const closure = props.page.closure!;
  return (
    <Shell tag={closure.kind === "archived" ? "Archived" : "Suspended"} title={`Open ${props.page.name} again?`}>
      {closure.told ? null : <TellOwner {...props} />}
      <dl className="m-0 pb-4">
        <Consequence title="Since">{day(closure.at)}, by {closure.by}. {closure.reason}</Consequence>
        <Consequence title="Team access">Give it back to {countText(props.page.team.length, "person", "people")}. They sign in again.</Consequence>
        <Consequence title="Public booking">Take new bookings again.</Consequence>
        <Consequence title="Messages">Send reminders again that are still due.</Consequence>
        <Consequence title="Billing">{props.page.pause ? "Stays paused until you resume it." : "Does not change."}</Consequence>
        <Consequence title="Owner">Gets one email about it. Clients get none.</Consequence>
      </dl>
      <Form {...props} action={reopenStudioAction} label="Give access back" busy="Opening…"><input type="hidden" name="closure" value={closure.id} /></Form>
    </Shell>
  );
}

function PauseControl(props: Props) {
  const { page } = props;
  if (page.pause) return (
    <Shell tag={page.pause.state === "paused" ? "Paused" : "Not confirmed by Stripe"} title={`Resume billing for ${page.name}?`}>
      <dl className="m-0 pb-4"><Consequence title="Paused since">{day(page.pause.at)}. {page.pause.reason}</Consequence><Consequence title="What happens">The next renewal is charged at {page.rate.value}. The paused time is not charged later.</Consequence></dl>
      <Form {...props} action={resumeBillingAction} label="Resume billing" busy="Resuming…" />
    </Shell>
  );
  if (!page.impact?.subscriptionRuns) return <Shell tag="Nothing to pause" title="No subscription runs"><p className={HINT}>{page.name} is not charged, so there is nothing to pause.</p></Shell>;
  return (
    <Shell tag="Review only" title={`Pause billing for ${page.name}?`}>
      <dl className="m-0 pb-4">
        <Consequence title="Billing">Starts now and lasts until you resume it. No renewal is charged in that time.</Consequence>
        <Consequence title="Studio access">Stays as it is.</Consequence>
        <Consequence title="Unpaid invoices">An invoice that failed before today stays owed.</Consequence>
      </dl>
      {page.canPause ? <Form {...props} action={pauseBillingAction} label="Pause billing" busy="Pausing…" /> : <p className={HINT}>Pausing works with Stripe test mode only for now.</p>}
    </Shell>
  );
}

const ROLE = { owner: "Owner", practitioner: "Practitioner", receptionist: "Receptionist" } as const;
function Member(props: Props) {
  const { team, name } = props.page;
  const owners = team.filter((p) => p.role === "owner").length;
  return (
    <Shell tag="Review only" title={`Who should leave ${name}?`}>
      <Form {...props} action={removeMemberAction} label="Remove access" busy="Removing…" danger>
        <fieldset className="m-0 border-0 p-0"><legend className="sr-only">Team member</legend>
          {team.length === 0 ? <p className={HINT}>Nobody has access.</p> : team.map((p) => {
            const last = p.role === "owner" && owners === 1;
            return (
              <label key={p.id} className={cx("flex min-h-[44px] items-center gap-3 border-b border-line py-2", last ? "text-fg-muted" : "cursor-pointer")}>
                <input type="radio" name="member" value={`${p.kind}:${p.id}`} disabled={last} required className={cx("size-[1.125rem] shrink-0 accent-[var(--color-accent)]", FOCUS_RING)} />
                <span className="min-w-0"><span className="block text-[0.9375rem] font-bold leading-6">{p.name}</span><span className="block break-words text-sm leading-5 text-fg-muted">{ROLE[p.role]}{p.email ? `, ${p.email}` : ""}{last ? ". The last owner has to stay." : ""}</span></span>
              </label>
            );
          })}
        </fieldset>
        <p className={HINT}>Only this studio is affected. Access to other studios stays, and so do the visits and charts this person made.</p>
      </Form>
    </Shell>
  );
}

function Deletion(props: Props) {
  const { page } = props;
  const request = page.deletion;
  if (request) return (
    <Shell tag={request.state === "approved" ? "Approved" : "Waiting for a second approval"} title={`Deletion of ${page.name}`}>
      <dl className="m-0 pb-4">
        <Consequence title="Asked for">{day(request.at)}, by {request.by}. {request.reason}</Consequence>
        <Consequence title="Keep the records until">{day(request.keepUntil + "T12:00:00Z")}. {request.note}</Consequence>
        <Consequence title="Now">Nothing is deleted. Hone has no button that deletes a studio.</Consequence>
        {request.state === "requested" && page.approvers < 2 ? <Consequence title="Second approval">Hone has one administrator, so nobody can approve this yet.</Consequence> : null}
      </dl>
      <Decide {...props} request={request.id} decisions={request.state === "requested" && !request.mine ? [["approved", "Approve"], ["declined", "Decline"]] : [["withdrawn", "Withdraw the request"]]} />
    </Shell>
  );
  return (
    <Shell tag="Request only" title={`Ask to delete ${page.name}?`}>
      <dl className="m-0 pb-4">
        <Consequence title="What it covers">{page.impact ? `${countText(page.impact.clients, "client record")}, ${countText(page.impact.charts, "chart")} and ${countText(page.impact.appointments, "booked visit")}.` : "This could not be read. Load the page again."}</Consequence>
        <Consequence title="What happens now">Only the request is saved. A second administrator has to approve it, and the studio has to be archived first.</Consequence>
        {page.impact && (page.impact.subscriptionRuns || page.impact.unpaidInvoices > 0 || page.impact.appointments > 0) ? <Consequence title="Still open">{[page.impact.subscriptionRuns && "a running subscription", page.impact.unpaidInvoices > 0 && "an unpaid invoice", page.impact.appointments > 0 && "booked visits"].filter(Boolean).join(", ")}. These have to be settled before an approval.</Consequence> : null}
      </dl>
      <Form {...props} action={requestDeletionAction} name label="Save the request" busy="Saving…" danger disabled={!page.impact}>
        <label className={LABEL}>Keep the records until<input type="date" name="keepUntil" required aria-describedby="control-said" className={cx(FIELD, "mt-1 block h-11 w-full font-normal")} /></label>
        <label className={LABEL}>Which rule or agreement sets that day<input name="note" required maxLength={1000} aria-describedby="control-said" className={cx(FIELD, "mt-1 block h-11 w-full font-normal")} /></label>
      </Form>
    </Shell>
  );
}

function Decide({ page, act, request, decisions }: Props & { request: string; decisions: [string, string][] }) {
  const [state, run, pending] = useActionState<ControlState, FormData>(act(decideDeletionAction), null);
  return <>
    <form action={run} className="grid gap-4">
      <input type="hidden" name="request" value={request} /><Asked page={page} name={false} said={state} /><Said state={state} />
      <div className="flex flex-wrap gap-3">{decisions.map(([value, label]) => <button key={value} type="submit" name="decision" value={value} disabled={pending} className={cx(actionClass("light"), "disabled:opacity-60")}>{label}</button>)}</div>
    </form>
    <SignInAgain state={state} />
  </>;
}

type Control = Exclude<ControlKey, "offer">;
// Constraint: a success turns the panel into the next step, so its answer is kept above that part.
export function ControlPanel({ control, page, closeHref }: Omit<Props, "act"> & { control: Control }) {
  const [said, setSaid] = useState({ message: "", times: 0 });
  const act = (action: Action): Action => async (before, form) => {
    const state = await action(before, form);
    startTransition(() => setSaid((last) => (state?.ok ? { message: state.message, times: last.times + 1 } : { ...last, message: "" })));
    return state;
  };
  return <>
    <p role="status" className="mb-4 rounded-md bg-success-surface px-3.5 py-2.5 text-[0.9375rem] leading-6 text-success-fg empty:hidden">{said.message}</p>
    <Fragment key={[said.times, page.closure?.id, page.pause?.state, page.deletion?.state].join()}><Panel control={control} page={page} closeHref={closeHref} act={act} /></Fragment>
  </>;
}

function Panel({ control, ...props }: Props & { control: Control }) {
  const { closure } = props.page;
  switch (control) {
    case "suspend": return closure ? <Closed {...props} /> : <Close {...props} kind="suspended" />;
    case "archive": return closure?.kind === "archived" ? <Closed {...props} /> : <Close {...props} kind="archived" />;
    case "pause": return <PauseControl {...props} />;
    case "member": return <Member {...props} />;
    case "delete": return <Deletion {...props} />;
  }
}
