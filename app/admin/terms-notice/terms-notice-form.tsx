"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { fieldControlClass } from "@/components/ui/field";
import { Option } from "@/components/ui/option";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { termsNoticePhrase } from "@/lib/legal/terms-notice-phrase";
import { termsNoticeAction, termsNoticeChoiceAction, termsNoticeDeliveryAction, type TermsNoticeResult } from "./actions";

type Person = { id: string; email: string; greeting: string; role: string; studios: string; sameMailbox: string; looksLikeTest: boolean; leftOut: boolean; leftOutAs: string; late: string | null; undecided: boolean; again: boolean; otherDay: string | null; open: boolean; state: { label: string; tone: StatusTone; detail: string | null } | null; applies: string | null };
type Props = { shown: string; version: string; stop: string | null; people: Person[] };

const ANSWER: Record<"phrase" | "undecided" | "nobody" | "changed" | "unread" | "failed" | "stopped", string> = {
  phrase: "The words do not match. Nothing was sent.",
  undecided: "Decide first about each person who accepted on the publish day. Nothing was sent.",
  nobody: "Nobody is left to send to. Nothing was sent.",
  changed: "The list or the text changed since you opened this page. Nothing was sent. Load the page again and check it.",
  unread: "The recipients could not be read. Nothing was sent.",
  failed: "The database did not accept it. Nothing was sent.",
  stopped: "Sending is not possible now. Nothing was sent. Load the page again to see why.",
};

const CHOICE: Record<Awaited<ReturnType<typeof termsNoticeChoiceAction>>, string> = {
  saved: "Saved. It stays like this until somebody changes it.",
  changed: "The list changed, so the choice was not saved. Load the page again.",
  failed: "The choice was not saved. Load the page again.",
  wrong_place: "This is not the live site, so the choice was not saved.",
};

function said(result: TermsNoticeResult): string {
  if (result.status === "dry_run") return `Dry run. Nothing was sent. It would go to ${result.would.length}: ${result.would.join(", ") || "nobody"}.`;
  if (result.status !== "done") return ANSWER[result.status];
  const { sent, failed, uncertain, pending, untouched } = result.tally;
  return [`Sent: ${sent}.`, failed ? `Refused: ${failed}.` : "", uncertain ? `Unknown: ${uncertain}. They are not sent again.` : "",
    pending + untouched ? `Not sent yet: ${pending + untouched}. Load the page again to see who.` : "",
    result.otherText ? `Not sent, because another text was saved for them at the same moment: ${result.otherText}.` : ""].filter(Boolean).join(" ");
}

export function TermsNoticeForm({ shown, version, stop, people }: Props) {
  const router = useRouter();
  const [ticked, setTicked] = useState<{ id: string; leaveOut: boolean } | null>(null);
  const [again, setAgain] = useState(false);
  const [real, setReal] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const open = people.filter((p) => p.open && !p.leftOut);
  const hadOne = open.filter((p) => p.again).length;
  const before = people.filter((p) => p.late === null);
  const late = people.filter((p) => p.late !== null);
  const toDecide = people.filter((p) => p.open && p.undecided).length;
  const count = open.length - (again ? 0 : hadOne);
  const words = termsNoticePhrase(count, version, again ? hadOne : 0);

  const run = (work: () => Promise<string>) => start(async () => {
    setAnswer(null);
    setAnswer(await work().catch(() => "No answer from Hone. Load the page again to see what happened before you do anything else."));
    setPhrase("");
    router.refresh();
  });
  const send = () => run(async () => said(await termsNoticeAction({ mode: real ? "send" : "dry_run", shown, again, phrase })));
  const choose = (id: string, leaveOut: boolean) => {
    setTicked({ id, leaveOut });
    run(async () => CHOICE[await termsNoticeChoiceAction({ userId: id, leaveOut })]);
  };
  const check = () => run(async () => {
    const result = await termsNoticeDeliveryAction();
    if (result.status === "wrong_place") return "This is not the live site, so the delivery was not checked.";
    if (result.status !== "read") return "The delivery could not be read.";
    const { delivered, bounced, waiting, unread } = result.tally;
    return `Delivered: ${delivered}. Bounced: ${bounced}. No news yet: ${waiting}. Could not be read: ${unread}.`;
  });

  const list = (rows: Person[]) => (
    <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
      {rows.map((p) => (
        <li key={p.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
          <span className="flex min-w-0 flex-1 basis-64 flex-col">
            <span className="break-words font-medium">{p.email}</span>
            <span className="text-fg-muted">{p.role}, {p.studios}. Begins with “{p.greeting}”</span>
            {p.late ? <span className="text-fg-muted">{p.late}</span> : null}
            {p.leftOutAs ? <span className="text-warning-fg">Left out as {p.leftOutAs}, a login of the same mailbox. {p.late ? "Including them" : "Clearing the box"} takes that back too.</span> : null}
            {p.sameMailbox ? <span className="text-fg-muted">Same person as {p.sameMailbox}. One email, to the address above.</span> : null}
            {p.otherDay ? <span className="text-warning-fg">{p.otherDay}</span> : null}
            {p.open && p.looksLikeTest ? <span className="text-warning-fg">The name looks like a test or a demo. {p.late ? "Include them" : "Clear the box"} only if this is a real studio.</span> : null}
            {p.applies ? <span className="text-fg-muted">The new version applies to them from {p.applies}.</span> : null}
            {p.state?.detail ? <span className="text-fg-muted">{p.state.detail}</span> : null}
          </span>
          {p.state ? <StatusPill tone={p.state.tone}>{p.state.label}</StatusPill> : null}
          {p.open && p.undecided ? (
            <span className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => choose(p.id, false)} disabled={pending} aria-label={`Include ${p.email}`}>Include</Button>
              <Button type="button" onClick={() => choose(p.id, true)} disabled={pending} aria-label={`Leave out ${p.email}`}>Leave out</Button>
            </span>
          ) : p.open ? (
            <label className="flex min-h-[44px] cursor-pointer items-center gap-2">
              <input type="checkbox" className="size-5" checked={(pending && ticked?.id === p.id ? ticked.leaveOut : p.leftOut) !== (p.late !== null)} disabled={pending} aria-label={`${p.late ? "Include" : "Leave out"} ${p.email}`}
                onChange={(event) => choose(p.id, event.target.checked !== (p.late !== null))} />
              {p.late ? "Include" : "Leave out"}
            </label>
          ) : null}
        </li>
      ))}
    </ul>
  );

  return (
    <form noValidate onSubmit={(event) => { event.preventDefault(); send(); }} className="flex flex-col gap-6">
      {before.length > 0 ? list(before) : null}
      {late.length > 0 ? (
        <section>
          <h3 className="text-base font-semibold">Accepted on or after the publish day ({late.length})</h3>
          <p className="mb-3 mt-1 max-w-[65ch] text-sm text-fg-muted">They get no email unless you include them. Hone knows the day they accepted, not which version they saw. Check it for each one. Include whoever had the older version or an older studio: somebody who joined that day before the new pages were live, a new member of an older studio, or somebody who came back. The choice is saved at once.</p>
          {toDecide > 0 ? <p className="mb-3 max-w-[65ch] text-sm text-warning-fg">Decide about {toDecide === 1 ? "1 person" : `${toDecide} people`} who accepted on the publish day. Until then no email can be sent.</p> : null}
          {list(late)}
        </section>
      ) : null}
      <fieldset className="flex max-w-xl flex-col gap-2" disabled={pending}>
        <legend className="mb-2 text-sm font-medium">What to do</legend>
        <Option kind="radio" name="mode" value="dry_run" checked={!real} onChange={() => setReal(false)} label="Dry run" description="Shows who would get it. Sends nothing." />
        <Option kind="radio" name="mode" value="send" checked={real} onChange={() => setReal(true)} disabled={stop !== null || toDecide > 0} label={`Send to ${count}`} description="Each person gets it once. It cannot be taken back." />
        {hadOne > 0 ? (
          <label className="flex min-h-[44px] cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" name="again" className="size-5 shrink-0" checked={again} onChange={(event) => setAgain(event.target.checked)} />
            Also send to the {hadOne} who may already have the email for another publish day. Without this they are skipped.
          </label>
        ) : null}
      </fieldset>
      {real ? (
        <label className="flex max-w-xl flex-col gap-1.5 text-sm font-medium">
          <span>Type <span className="font-semibold">{words}</span> to confirm</span>
          <input value={phrase} onChange={(event) => setPhrase(event.target.value)} autoComplete="off" className={fieldControlClass()} />
        </label>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" variant={real ? "danger" : "primary"} pending={pending} disabled={real && phrase.trim() !== words}>{real ? "Send the emails" : "Do a dry run"}</Button>
        {people.some((p) => p.state) ? <Button type="button" onClick={check} disabled={pending}>Check delivery</Button> : null}
      </div>
      {answer ? <p role="status" className="max-w-[65ch] text-sm">{answer}</p> : null}
    </form>
  );
}
