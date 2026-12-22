import Link from "next/link";

import { PendingLink } from "@/components/pending-link";
import { buttonClasses } from "@/components/ui/button";
import { TEXT_LINK_FEEDBACK, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { Explain } from "@/components/ui/explain";
import { ErrorState } from "@/components/ui/feedback-state";
import { Panel } from "@/components/ui/panel";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import type { StatusTone } from "@/components/ui/status-pill";
import { STATUS_TONE } from "@/components/ui/status-tone";
import {
  archiveAdvice,
  duplicatesHref,
  evidenceToken,
  maskedRows,
  PAIR_LABEL,
  pairKey,
  pairLine,
  type DuplicatePair,
  type DuplicateParams,
  type PairKind,
  type ReviewClient,
} from "@/lib/clients/duplicate-review";
import type { DuplicateRead, DuplicateView } from "@/lib/clients/duplicate-review-read";
import { clientDisplayName } from "@/lib/clients/identity";
import { formatStudioDate } from "@/lib/clients/last-visit";

import { DuplicateList, type DuplicateItem } from "./duplicate-list";

const TONE: Record<PairKind, StatusTone> = { likely: STATUS_TONE.needs_action, possible: STATUS_TONE.information, family: STATUS_TONE.nothing_to_do };

const BOOKED_NOTE = "Neither can be archived yet. Hone cannot move a booked visit to the other record, so wait until it is done.";
const SPLIT_NOTE = "The visit history and the email are on different records. Open both before you archive one.";

export function DuplicatesHeader() {
  return (
    <header>
      <Link href="/clients" className={cx("inline-flex min-h-11 items-center text-sm text-fg-muted pointer-fine:min-h-0", TEXT_LINK_FEEDBACK)}>Back to clients</Link>
      <h1 className="text-xl font-semibold">Possible duplicates</h1>
      <p className="mt-1 text-sm text-fg-muted">Clients who may have two records. Hone never merges records.</p>
    </header>
  );
}

export function DuplicatesSkeleton() {
  return (
    <div aria-busy="true">
      <p role="status" className="sr-only">Looking for possible duplicates…</p>
      <Panel title="To review">
        {[0, 1].map((i) => <Skeleton key={i} className="h-64 w-full" />)}
      </Panel>
    </div>
  );
}

function toItem(pair: DuplicatePair, view: DuplicateView, timeZone: string): DuplicateItem {
  const both = <T,>(of: (c: ReviewClient) => T): [T, T] => [of(pair.a), of(pair.b)];
  const visit = (known: ReadonlyMap<string, string> | null) => (c: ReviewClient) => {
    const at = known?.get(c.id);
    return known === null ? "Could not check" : at === undefined ? "None" : formatStudioDate(at, timeZone);
  };
  const added = both((c) => formatStudioDate(c.created_at, timeZone));
  const { lastVisits, nextVisits } = view;
  const blocks = pair.kind === "family" ? null : archiveAdvice(pair, lastVisits, nextVisits);
  const neither = blocks !== null && lastVisits !== null && nextVisits !== null && blocks.every((block) => block !== null);
  return {
    key: pairKey(pair.a.id, pair.b.id),
    ids: both((c) => c.id),
    names: both(clientDisplayName),
    added,
    archive: blocks && both((c) => {
      const block = blocks[c === pair.a ? 0 : 1];
      return block === null ? { href: `/clients/${c.id}/edit#client-archive` } : { block };
    }),
    archiveNote: !neither ? null : blocks.includes("Has a visit booked") ? BOOKED_NOTE : SPLIT_NOTE,
    label: PAIR_LABEL[pair.kind],
    tone: TONE[pair.kind],
    line: pairLine(pair),
    seen: evidenceToken(pair.signals),
    rows: [
      ...maskedRows(pair),
      { label: "Added", values: added, match: null },
      { label: "Last visit", values: both(visit(lastVisits)), match: null },
      { label: "Next visit", values: both(visit(nextVisits)), match: null },
    ],
  };
}

export function DuplicatesScreen({ read, params, timeZone }: { read: DuplicateRead; params: DuplicateParams; timeZone: string }) {
  if (read.access === "refused") return <p className="text-sm text-fg-muted">Only studio owners can review possible duplicates.</p>;
  if (!read.ok) return <ErrorState title="Could not check for duplicates" description="Nothing has changed." retry={{ href: duplicatesHref(params.show, params.page) }} />;
  const { view } = read;
  const remembers = view.remembering === "on";
  const separate = view.show === "separate";
  return (
    <div className="flex flex-col gap-4">
      {remembers ? (
        <SegmentedControl
          kind="links"
          as="group"
          currentIs="true"
          label="Which pairs"
          className="self-start"
          current={view.show}
          items={[
            { key: "review", label: `To review ${view.counts.review}`, href: duplicatesHref() },
            { key: "separate", label: `Kept separate ${view.counts.separate}`, href: duplicatesHref("separate") },
          ]}
        />
      ) : null}
      {view.remembering === "unavailable" ? <p role="status" className="text-sm text-fg">Could not read which pairs you kept separate, so every pair is shown. Reload to try again.</p> : null}
      {view.rememberedCapped ? <p role="status" className="text-sm text-fg">You have kept more pairs separate than Hone can keep track of, so some older ones show again.</p> : null}
      <Panel title={`${separate ? "Kept separate" : "To review"} (${view.counts[view.show]})`}>
        <DuplicateList key={view.show} items={view.pairs.map((p) => toItem(p, view, timeZone))} mode={!remembers ? "view" : view.show} />
        {view.counts[view.show] === 0 ? (
          separate ? (
            <EmptyState inset title="Nothing kept separate" description="Pairs you keep separate are listed here, so you can look again." />
          ) : (
            <EmptyState inset title="No possible duplicates" description="No two clients share a phone, or a name and date of birth, and no first visit was booked with another client's email." />
          )
        ) : null}
        {view.pageCount > 1 ? (
          <nav aria-label="Pages" className="flex items-center gap-3 text-sm text-fg-muted">
            {view.page > 1 ? <PendingLink rel="prev" href={duplicatesHref(view.show, view.page - 1)} className={buttonClasses({ size: "sm" })}>Previous</PendingLink> : null}
            <span>Page {view.page} of {view.pageCount}</span>
            {view.page < view.pageCount ? <PendingLink rel="next" href={duplicatesHref(view.show, view.page + 1)} className={buttonClasses({ size: "sm" })}>Next</PendingLink> : null}
          </nav>
        ) : null}
        <Explain summary="What if they are the same person?">
          <ol className="flex list-decimal flex-col gap-1 pl-4">
            <li>Open both records and choose the one to keep. It is usually the one with the visit history and the email. If one was booked with the other&apos;s email, keep the record that already has it.</li>
            <li>A booked visit stays on its record. Hone cannot move it, so wait until the visit is done before you archive that record.</li>
            <li>Add anything missing to the one you keep. Only one record can have an email, even after archiving. Take it off the other record first.</li>
            <li>Archive the other. Its charts, forms and payments stay on it, and you can bring it back.</li>
          </ol>
        </Explain>
        <Explain summary="How does Hone choose these?">
          <ul className="flex list-disc flex-col gap-1 pl-4">
            <li>Two clients are shown when they have the same phone, or the same name and date of birth. Archived clients are left out.</li>
            <li>They are also shown when someone booked a first visit online with an email saved on another client.</li>
            <li>Families often share a phone or an email, so a match does not prove they are the same person.</li>
            {remembers ? <li>Keep separate only changes your own list. A pair comes back if something new matches, such as a date of birth.</li> : null}
          </ul>
        </Explain>
      </Panel>
      {!separate && view.sharedNumbers.length > 0 ? (
        <Panel title="Phone numbers used by many clients">
          <p className="text-sm text-fg-muted">This is usually a studio or placeholder number, so these clients are not compared two by two.</p>
          {view.sharedNumbers.map((n) => (
            <Explain key={n.clients[0]!.id} summary={`Number ending in ${n.lastFour}: ${n.clients.length} clients`}>
              <ul className="flex flex-col text-sm">
                {n.clients.map((c) => (
                  <li key={c.id}>
                    <Link href={`/clients/${c.id}`} prefetch={false} className={cx("inline-flex min-h-11 items-center text-fg [overflow-wrap:anywhere] pointer-fine:min-h-8", TEXT_LINK_FEEDBACK)}>{clientDisplayName(c)}</Link>
                  </li>
                ))}
              </ul>
            </Explain>
          ))}
        </Panel>
      ) : null}
    </div>
  );
}
