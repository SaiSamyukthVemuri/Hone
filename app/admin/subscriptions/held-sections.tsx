import { FormattedDateTime } from "@/components/formatted-date-time";
import { ErrorState } from "@/components/ui/feedback-state";
import type { HeldPurchase } from "@/lib/admin/console-reads";
import type { UnfinishedHeld } from "@/lib/admin/held";
import { heldPurchaseMessage } from "@/lib/subscriptions/paid-studio-alert";
import { PLANS } from "@/lib/subscriptions/plans";
import { LIST } from "../studio-parts";
import { StripeLink } from "../subscription-parts";
import { HeldRecord, HeldSettle } from "./held-settle";

export type HeldFacts = { held: HeldPurchase[] | null; unfinished: UnfinishedHeld[] | null; links: Map<string, { id: string; name: string }[] | null>; live: boolean; linked: boolean };
export function HeldSections({ held, unfinished, links, live, linked }: HeldFacts) {
  return (
    <div className="mt-8 flex flex-col gap-8 empty:hidden">
      {held === null || held.length > 0 ? <Held held={held} links={links} live={live} linked={linked} /> : null}
      {held !== null && (unfinished === null || unfinished.length > 0) ? <Unfinished list={unfinished} linked={linked} /> : null}
    </div>
  );
}

function Held({ held, links, live, linked }: { held: HeldPurchase[] | null; links: Map<string, { id: string; name: string }[] | null>; live: boolean; linked: boolean }) {
  return (
    <section id="held" className="scroll-mt-4">
      <h2 className="mb-3 text-lg font-semibold tracking-tight">Paid, but on hold</h2>
      {held === null ? <ErrorState title="The payments on hold could not be read" description="Reload the page to try again." /> : (
        <ul className={LIST}>
          {held.map((h) => (
            <li key={h.id} className="flex flex-wrap items-start gap-x-6 gap-y-2 px-4 py-3 text-sm">
              <span className="min-w-0 flex-1 basis-72">
                <span className="block font-medium">{h.studioName}</span>
                <span className="block text-fg-muted">{h.ownerEmail}{h.plan ? `, ${PLANS[h.plan].label}` : ""}</span>
                <span className="mt-1 block max-w-prose">{heldPurchaseMessage({ reason: h.reason, intent: h.targetStudioId ? "existing" : "first", studio: h.targetStudioId })}</span>
              </span>
              <span className="text-fg-muted">Since <FormattedDateTime iso={h.heldAt} format="date" /></span>
              {linked ? <StripeLink live={live} kind="subscriptions" id={h.subscription}>Stripe</StripeLink> : null}
              {links.get(h.id) === null ? <p role="alert" className="basis-full">The buyer&apos;s studios could not be read. Reload the page.</p> : null}
              {linked ? <HeldSettle attempt={h.id} studios={links.get(h.id) ?? []} existing={h.targetStudioId !== null} /> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Unfinished({ list, linked }: { list: UnfinishedHeld[] | null; linked: boolean }) {
  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold tracking-tight">Settled, but not recorded yet</h2>
      {list === null ? <ErrorState title="The settled payments could not be read" description="Reload the page to try again." /> : (
        <ul className={LIST}>
          {list.map((one) => (
            <li key={one.attempt} className="flex flex-wrap items-start gap-x-6 gap-y-2 px-4 py-3 text-sm">
              <span className="min-w-0 flex-1 basis-72">
                <span className="block break-words font-medium">{one.name}</span>
                <span className="mt-1 block max-w-prose">This payment is no longer on hold. Hone could not record yet if the subscription was canceled in Stripe.</span>
              </span>
              <span className="text-fg-muted">Since <FormattedDateTime iso={one.since} format="date" /></span>
              {linked ? <HeldRecord attempt={one.attempt} /> : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
