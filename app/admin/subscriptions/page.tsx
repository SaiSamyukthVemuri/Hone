import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { COVER_LINK, INTERACTIVE_ROW, cx } from "@/components/ui/control-base";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { readUnfinishedHeld, studiosToLink, type UnfinishedHeld } from "@/lib/admin/held";
import { readHeldPurchases, readSubscriptions, type HeldPurchase, type StudioSubscription } from "@/lib/admin/console-reads";
import { monthlyTotal, readRenewals, type Renewal } from "@/lib/admin/renewals";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { fetchAllRows } from "@/lib/export/paginate";
import { heldPurchaseMessage } from "@/lib/subscriptions/paid-studio-alert";
import { PLANS, subscriptionMoney } from "@/lib/subscriptions/plans";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { LIST } from "../studio-parts";
import { NextDate, StripeLink, SubscriptionStatus } from "../subscription-parts";
import { HeldRecord, HeldSettle } from "./held-settle";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Subscriptions · Admin", robots: { index: false, follow: false } };

const URGENT: StudioSubscription["status"][] = ["paused", "past_due", "canceling", "active", "canceled"];

export default async function SubscriptionsPage() {
  await requirePlatformAdmin();
  const admin = createAdminClient();
  const [subscriptions, held, stripe, names] = await Promise.all([
    readSubscriptions(admin), readHeldPurchases(admin), readRenewals(),
    fetchAllRows<{ id: string; name: string }>(async (from, to) => await admin.from("studios").select("id, name").order("id").range(from, to), { rowKey: (row) => row.id })
      .then(({ data }) => new Map((data ?? []).map((row) => [row.id, row.name]))),
  ]);
  const unfinished = await readUnfinishedHeld(admin, held);
  const renewals = stripe?.answer ?? null;
  const live = stripe?.live ?? false;
  const list = (subscriptions ?? []).map((s) => ({ ...s, name: names.get(s.studioId) ?? "Name unknown" }))
    .sort((a, b) => URGENT.indexOf(a.status) - URGENT.indexOf(b.status) || a.name.localeCompare(b.name));
  const total = subscriptions && monthlyTotal(subscriptions, renewals);
  const taken = new Set(list.map((s) => s.studioId));
  const links = new Map(await Promise.all((held ?? []).map(async (h) =>
    [h.id, (await studiosToLink(admin, h))?.filter((id) => !taken.has(id)).map((id) => ({ id, name: names.get(id) ?? "Name unknown" })) ?? null] as const)));
  const running = subscriptions?.filter((s) => s.status !== "canceled").length ?? null;
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={stripe && !live ? <span className="flex flex-wrap items-center gap-3">Subscriptions<StatusPill tone="info">Stripe test account</StatusPill></span> : "Subscriptions"}
        description="Studios that pay Hone by card. Only the studio's owner can change or cancel a plan."
      />
      {stripe === null ? <p role="status" className="text-sm">Hone has no Stripe key for its subscriptions here, so prices and renewal dates are unknown.</p>
        : renewals === null ? <ErrorState title="Stripe did not answer" description="Prices and renewal dates are unknown. Reload the page to try again." /> : null}
      {held === null || held.length > 0 ? <Held held={held} links={links} live={live} linked={stripe !== null} /> : null}
      {held !== null && (unfinished === null || unfinished.length > 0) ? <Unfinished list={unfinished} linked={stripe !== null} /> : null}
      {subscriptions === null ? <ErrorState title="The subscriptions could not be read" description="Reload the page to try again." /> : (
        <section>
          <div className="mb-3 flex flex-wrap items-baseline gap-x-6 gap-y-1">
            <h2 className="text-lg font-semibold tracking-tight">{running} running</h2>
            <p className="text-sm text-fg-muted">{total === null ? "Monthly total unknown" : `${subscriptionMoney(total)} a month before tax and discounts, unpaid ones included`}</p>
          </div>
          {list.length === 0 ? <EmptyState title="No subscriptions yet" description="A studio appears here once its first payment went through." /> : (
            <ul className={LIST}>{list.map((s) => <Row key={s.studioId} subscription={s} name={s.name} renewal={renewals?.of.get(s.subscription)} live={live} linked={stripe !== null} />)}</ul>
          )}
        </section>
      )}
    </div>
  );
}

function Row({ subscription: s, name, renewal, live, linked }: { subscription: StudioSubscription; name: string; renewal: Renewal | undefined; live: boolean; linked: boolean }) {
  return (
    <li className={cx("relative flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm", INTERACTIVE_ROW)}>
      <Link href={`/admin/studios/${s.studioId}`} className={cx("min-w-0 flex-1 basis-56 truncate font-medium", COVER_LINK)}>{name}</Link>
      <span className="w-40">{PLANS[s.plan].label}{renewal?.monthlyCents != null ? `, ${subscriptionMoney(renewal.monthlyCents, renewal.currency)}` : ""}</span>
      <span className="flex flex-wrap items-center gap-2 lg:w-44"><SubscriptionStatus status={s.status} /></span>
      <span className="text-fg-muted lg:w-48"><NextDate subscription={s} renewsAt={renewal?.renewsAt} /></span>
      {linked ? <span className="ml-auto"><StripeLink live={live} kind="subscriptions" id={s.subscription}>Stripe</StripeLink></span> : null}
    </li>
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
