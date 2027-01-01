import Link from "next/link";
import { FormattedDateTime } from "@/components/formatted-date-time";
import { buttonClasses } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/feedback-state";
import { PageHeader } from "@/components/ui/page-header";
import { StatusPill } from "@/components/ui/status-pill";
import { requirePlatformAdmin } from "@/lib/auth/require-platform-admin";
import { SAAS_BUSINESS_TAX_CODE } from "@/lib/subscriptions/checkout-session";
import { billingKeySet, billingRuns, isOver, neverStarted, readTaxOverview, taxDay, type TaxHistoryRow, type TaxOverview, type TaxProblem, type TaxStudio } from "@/lib/subscriptions/tax-admin";
import { BILLING_IS_OFF, isIn, TAX_PLACES } from "@/lib/subscriptions/tax-places";
import type { TaxRegistration, TaxSettings } from "@/lib/subscriptions/tax-registrations";

import { EmailsWaiting } from "./emails-waiting";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
export const metadata = { title: "Taxes · Admin", robots: { index: false, follow: false } };

const LIST = "divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface";
const ROW = "flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm";
const PROBLEM: Record<TaxProblem, string> = {
  unfinished: "Stripe could not finish the last invoice, so nobody was charged. Open it to see why.",
  charged_without_tax: "The last invoice was charged while tax was off. Ask the accountant if tax is owed on it.",
  no_place: "Stripe turned tax off because the billing address gives no place.",
  tax_off: "Tax is off for this subscription.",
};
const STILL_STARTS = "Stripe still begins a planned start on its day, and no owner is emailed. To stop it, switch billing on and cancel it here.";
const FIRST_SHOWN = 5;
const aboutAnInvoice = ({ problems }: TaxStudio) => problems.includes("unfinished") || problems.includes("charged_without_tax");
const OTHER_REGIONS: Record<string, string> = {
  DE: "Delaware", MT: "Montana", NH: "New Hampshire", OR: "Oregon", AB: "Alberta", NB: "New Brunswick", NL: "Newfoundland and Labrador",
  NS: "Nova Scotia", NT: "Northwest Territories", NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island", YT: "Yukon",
};
const HISTORY_OUTCOME = { done: null, refused: "Refused by Stripe", unknown: "No answer from Stripe" } as const;

export default async function TaxesPage() {
  await requirePlatformAdmin();
  const title = "Taxes";
  const description = "Tax on Hone's own subscriptions. Payments from clients to studios are not part of this.";
  if (!billingKeySet()) {
    return <div className="flex flex-col gap-8"><PageHeader title={title} description={description} /><p role="status" className="text-sm">Hone has no Stripe key for its subscriptions here, so nothing can be read or changed.</p></div>;
  }
  const on = billingRuns();
  const taxes = await readTaxOverview();
  const wrong = (taxes.studios?.filter((studio) => studio.problems.length > 0) ?? [])
    .sort((a, b) => Number(aboutAnInvoice(b)) - Number(aboutAnInvoice(a)) || (a.renewsAt ?? 0) - (b.renewsAt ?? 0));
  const rest = wrong.slice(FIRST_SHOWN);
  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title={taxes.live ? title : <span className="flex flex-wrap items-center gap-3">{title}<StatusPill tone="info">Stripe test account</StatusPill></span>}
        description={description}
        action={on && taxes.registrations && taxes.studios ? <Link href="/admin/taxes/new" className={buttonClasses({ variant: "primary" })}>Start collecting</Link> : null}
      />
      {on ? null : <p role="status" className="max-w-[65ch] text-sm">{BILLING_IS_OFF}{startsLater(taxes) ? ` ${STILL_STARTS}` : ""}</p>}
      {waitingIn(taxes).map((emails) => <EmailsWaiting key={emails.place} {...emails} on={on} />)}
      {taxes.settings && !taxes.settings.ready ? <ErrorState title="Stripe Tax is not ready" description="Set the head office in Stripe under Tax, Settings. Until then Hone cannot open a payment page." /> : null}
      {taxes.settings && (taxes.settings.code !== SAAS_BUSINESS_TAX_CODE || !["exclusive", "inferred_by_currency"].includes(taxes.settings.behavior ?? ""))
        ? <ErrorState title="A default in Stripe changed" description="Hone expects the code for business software and tax added on top of the price. Compare the settings below with Stripe." /> : null}
      {noGstFromHere(taxes) ? <ErrorState title="Stripe adds no GST or HST" description="The simplified registration works only while the head office is outside Canada. In Stripe it is in Canada now." /> : null}
      {!taxes.studios ? <ErrorState title="The studios could not be read" description="So invoices that need a correction may be missing here." retry={{ href: "/admin/taxes" }} /> : null}
      {wrong.length > 0 ? (
        <Section title="To correct">
          <ul className={LIST}>{wrong.slice(0, FIRST_SHOWN).map((studio, index) => <ProblemRow key={index} studio={studio} live={taxes.live} on={on} />)}</ul>
          {rest.length > 0 ? <More label={`Show ${rest.length} more`}>{rest.map((studio, index) => <ProblemRow key={index} studio={studio} live={taxes.live} on={on} />)}</More> : null}
        </Section>
      ) : null}
      <Places taxes={taxes} on={on} />
      <Section title="In Stripe">{taxes.settings ? <Settings settings={taxes.settings} readAt={taxes.readAt} /> : <ErrorState title="Stripe did not answer" description="The settings are unknown right now." retry={{ href: "/admin/taxes" }} />}</Section>
      <Section title="History">
        {!taxes.history ? <ErrorState title="The history could not be read" description="So emails that are not ready may be missing on this page." retry={{ href: "/admin/taxes" }} />
          : taxes.history.shown.length === 0 ? <p className="text-sm text-fg-muted">No changes from Hone yet.</p>
          : <ul className={LIST}>{taxes.history.shown.map((row, index) => <HistoryRow key={index} row={row} />)}</ul>}
      </Section>
    </div>
  );
}

const waitingIn = ({ history, registrations }: TaxOverview) =>
  history?.emailsWaiting.filter((emails) => registrations?.some((r) => r.place?.key === emails.place && !isOver(r))) ?? [];

const startsLater = ({ registrations }: TaxOverview) => Boolean(registrations?.some((r) => r.state === "coming" && !isOver(r)));

const noGstFromHere = ({ settings, registrations }: TaxOverview) =>
  settings?.office?.country === "CA" && Boolean(registrations?.some((r) => r.kind === "simplified" && !isOver(r)));

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return <section><h2 className="mb-3 text-lg font-semibold tracking-tight">{title}</h2>{children}</section>;
}

function More({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <details>
      <summary className="flex min-h-[44px] w-fit cursor-pointer items-center text-sm font-medium text-fg-muted hover:text-fg">{label}</summary>
      <ul className={LIST}>{children}</ul>
    </details>
  );
}

function Places({ taxes: { registrations, studios }, on }: { taxes: TaxOverview; on: boolean }) {
  if (!registrations) return <Section title="Where Hone collects"><ErrorState title="Stripe did not answer" description="Where Hone collects is unknown right now." retry={{ href: "/admin/taxes" }} /></Section>;
  const open = registrations.filter((r) => !isOver(r));
  const active = open.filter((r) => r.state === "active");
  const coming = open.filter((r) => r.state === "coming");
  const over = registrations.filter(isOver);
  return (
    <>
      <Section title="Where Hone collects">
        {active.length === 0
          ? <EmptyState title="Hone collects no tax" description="Stripe adds no tax anywhere until you start in a place where Hone is registered." />
          : <ul className={LIST}>{active.map((r) => <PlaceRow key={r.id} registration={r} studios={studios} on={on} />)}</ul>}
        <p className="mt-3 max-w-[65ch] text-sm text-fg-muted">This tells Stripe to add tax. It does not register Hone with a government, and ending it here does not end that registration.</p>
      </Section>
      {coming.length > 0 ? <Section title="Starts later"><ul className={LIST}>{coming.map((r) => <PlaceRow key={r.id} registration={r} studios={studios} on={on} />)}</ul></Section> : null}
      {over.length > 0 ? <More label={`Ended (${over.length})`}>{over.map((r) => <PlaceRow key={r.id} registration={r} studios={null} on={on} />)}</More> : null}
    </>
  );
}

function when(r: TaxRegistration): string {
  const zone = r.place?.zone ?? "UTC";
  if (neverStarted(r)) return "Canceled before it started";
  if (r.state === "ended") return `${taxDay(r.from, zone)} to ${taxDay(r.until!, zone)}`;
  const end = r.until ? `, ends ${taxDay(r.until, zone)}` : "";
  return (r.state === "coming" ? "Starts " : "Since ") + taxDay(r.from, zone) + end;
}

function PlaceRow({ registration: r, studios, on }: { registration: TaxRegistration; studios: TaxStudio[] | null; on: boolean }) {
  const there = r.place && studios ? studios.filter((studio) => isIn(r.place!, studio)) : null;
  const charged = there?.filter((studio) => studio.tax > 0).length ?? 0;
  const kind = r.kind === "simplified" ? "GST and HST, simplified" : r.place?.tax ?? "Set in Stripe";
  return (
    <li className={ROW}>
      <span className="flex min-w-0 flex-1 basis-48 flex-col">
        <span className="font-medium">{r.label}</span>
        <span className="text-fg-muted">{kind}</span>
      </span>
      <span className="basis-48 text-fg-muted">{when(r)}</span>
      {there ? <span className="basis-48 text-fg-muted">{there.length === 0 ? "No studios there" : `${there.length === 1 ? "1 studio" : there.length + " studios"}, ${charged} charged tax`}</span> : null}
      {on && r.place && !isOver(r) ? <Link href={"/admin/taxes/" + r.id} aria-label={(r.state === "coming" ? "Cancel " : "End ") + r.label} className={buttonClasses({ size: "sm", className: "ml-auto min-w-20" })}>{r.state === "coming" ? "Cancel" : "End"}</Link> : null}
    </li>
  );
}

function ProblemRow({ studio, live, on }: { studio: TaxStudio; live: boolean; on: boolean }) {
  const off = studio.problems.some((problem) => problem === "no_place" || problem === "tax_off");
  return (
    <li className={ROW}>
      <span className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
        {studio.id ? <Link href={"/admin/studios/" + studio.id} className="w-fit font-medium underline-offset-2 hover:underline">{studio.name}</Link> : <span className="font-medium">{studio.name}</span>}
        {studio.problems.map((problem) => <span key={problem} className="text-fg-muted">{PROBLEM[problem]}</span>)}
        {off ? <span className="text-fg-muted">{!on ? "Billing is switched off here, so Hone does not turn it on and emails nobody." : studio.id ? "Hone turns it on before the renewal, or emails the owner when the address is missing." : "No studio in Hone has this subscription, so nobody is emailed."}</span> : null}
      </span>
      {studio.renewsAt ? <span className="text-fg-muted">Renews {taxDay(studio.renewsAt, "UTC")}</span> : null}
      {studio.invoice && (!studio.id || aboutAnInvoice(studio)) ? <a href={`https://dashboard.stripe.com/${live ? "" : "test/"}invoices/${studio.invoice}`} target="_blank" rel="noreferrer" className={buttonClasses({ size: "sm" })}>Open in Stripe</a> : null}
    </li>
  );
}

function Settings({ settings, readAt }: { settings: TaxSettings; readAt: string }) {
  const { office, code, behavior } = settings;
  const country = office ? new Intl.DisplayNames("en", { type: "region" }).of(office.country) : null;
  const state = office?.state ? TAX_PLACES.find((place) => place.country === office.country && place.region === office.state)?.name ?? OTHER_REGIONS[office.state] ?? office.state : null;
  const facts: Array<[string, React.ReactNode]> = [
    ["Automatic tax", settings.ready ? "On for every new subscription" : "Not ready"],
    ["Head office", office ? [state, country].filter(Boolean).join(", ") : "Not set"],
    ["Hone is taxed as", code === SAAS_BUSINESS_TAX_CODE ? "Software for businesses" : code ?? "Not set"],
    ["Prices", behavior === "inclusive" ? "Tax inside the price" : "Tax on top of the price"],
    ["Read from Stripe", <FormattedDateTime key="read" iso={readAt} />],
  ];
  return (
    <dl className="grid max-w-2xl gap-x-6 gap-y-2 text-sm sm:grid-cols-[12rem_minmax(0,1fr)]">
      {facts.map(([term, value]) => <div key={term} className="contents"><dt className="text-fg-muted">{term}</dt><dd className="mb-2 sm:mb-0">{value}</dd></div>)}
    </dl>
  );
}

function HistoryRow({ row }: { row: TaxHistoryRow }) {
  const problem = HISTORY_OUTCOME[row.outcome];
  return (
    <li className={ROW}>
      <span className="flex min-w-0 flex-1 basis-72 flex-col gap-0.5">
        <span className="font-medium">{row.what === "Start" ? "Start in" : "End in"} {row.place}{row.detail ? `, ${row.detail}` : ""}</span>
        {row.reason ? <span className="text-fg-muted">{row.reason}</span> : null}
      </span>
      {problem ? <StatusPill tone={row.outcome === "unknown" ? "warning" : "danger"}>{problem}</StatusPill> : null}
      <span className="flex flex-col text-fg-muted sm:text-right"><FormattedDateTime iso={row.at} /><span>{row.who}</span></span>
    </li>
  );
}
