import { PendingLink } from "@/components/pending-link";
import {
  ANALYTICS_ACCESS_NOTE,
  FORMER_TEAM_MEMBER_LABEL,
  SOURCES_BOOKINGS_NOTE,
  SOURCES_INTRO,
  SOURCES_NEW_CLIENTS_NOTE,
  SOURCES_NOT_RECORDED_NOTE,
  SOURCES_COLLECTED_NOTE,
  SOURCES_TITLE,
  UNATTRIBUTED_LABEL,
} from "@/lib/business-analytics/copy";
import { FIGURE_UNAVAILABLE_COPY } from "@/lib/business-analytics/figure";
import type { OverviewView } from "@/lib/business-analytics/overview-model";
import { overviewQuery, type OverviewParams } from "@/lib/business-analytics/overview-params";

import { BUTTON, Controls, OVERVIEW_PATH, PageTitle, SOURCES_PATH, Tabs } from "./overview-screen";

export type SourcesScreenProps = {
  view: OverviewView;
  params: OverviewParams;
  notices: readonly string[];
  practitionerOptions: ReadonlyArray<{ id: string; label: string }>;
  format: (cents: number) => string;
};

const NOT_AVAILABLE = "Not available";

export function SourcesScreen({ view, params, notices, practitionerOptions, format }: SourcesScreenProps) {
  const base = overviewQuery(params);
  const showing =
    params.practitioner.kind === "all"
      ? "Everyone"
      : params.practitioner.kind === "unattributed"
        ? UNATTRIBUTED_LABEL
        : (practitionerOptions.find((o) => o.id === (params.practitioner as { practitionerId: string }).practitionerId)?.label ?? FORMER_TEAM_MEMBER_LABEL);
  const periodLine = `${view.currentLabel}.`;
  const currencyWord = view.currency ? view.currency.toUpperCase() : null;
  const figure = view.sources ?? { available: false as const, reason: "read_failed" as const };
  const money = (c: number | null) => (c === null ? NOT_AVAILABLE : format(c));
  const count = (n: number | null) => (n === null ? NOT_AVAILABLE : String(n));

  return (
    <div className="space-y-6">
      <header className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <PageTitle />
          <div className="flex flex-wrap gap-2">
            <a href={`${SOURCES_PATH}/export.csv${base}`} className={BUTTON}>Export data</a>
          </div>
        </div>
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-line pb-5">
          <Tabs current="Sources" query={base} />
          <Controls params={params} options={practitionerOptions} action={SOURCES_PATH} />
        </div>
        <div className="space-y-1">
          <p className="text-sm text-fg-muted">{periodLine}</p>
          <p className="text-sm font-medium text-fg" data-showing="">Showing: {showing}</p>
        </div>
        {notices.length > 0 ? (
          <ul className="space-y-1 text-sm text-fg" role="status">
            {notices.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        ) : null}
      </header>

      <section aria-labelledby="src-h" className="space-y-3">
        <div className="space-y-1">
          <h2 id="src-h" className="text-lg font-semibold tracking-tight text-fg">{SOURCES_TITLE}</h2>
          <p className="text-sm text-fg-muted">{SOURCES_INTRO}</p>
        </div>
        {figure.available ? (
          <>
            <div className="overflow-x-auto rounded-xl border border-line bg-surface" data-figure="src-table">
              <table className="w-full min-w-[36rem] text-sm">
                <thead>
                  <tr className="border-b border-line bg-surface-sunken text-left text-xs text-fg-muted">
                    <th scope="col" className="px-3 py-2.5 font-medium">Source</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">New clients</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">Bookings</th>
                    <th scope="col" className="px-3 py-2.5 text-right font-medium">Collected (by visit date){currencyWord ? ` (${currencyWord})` : ""}</th>
                  </tr>
                </thead>
                <tbody>
                  {figure.value.rows.map((r) => (
                    <tr key={r.key} className="border-b border-line" data-source={r.key}>
                      <th scope="row" className="px-3 py-2.5 text-left font-medium text-fg">{r.label}</th>
                      <td className="px-3 py-2.5 text-right tabular-nums">{count(r.newClients)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{r.bookings}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(r.collectedCents)}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-surface-sunken font-semibold" data-source="total">
                    <th scope="row" className="px-3 py-2.5 text-left text-fg">Total</th>
                    <td className="px-3 py-2.5 text-right tabular-nums">{count(figure.value.total.newClients)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{figure.value.total.bookings}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(figure.value.total.collectedCents)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
            {!figure.value.newClients.available ? (
              <p className="text-xs text-fg" role="status" data-new-clients-unavailable="">New clients: {FIGURE_UNAVAILABLE_COPY[figure.value.newClients.reason]}</p>
            ) : null}
            {!figure.value.collected.available ? (
              <p className="text-xs text-fg" role="status" data-collected-unavailable="">Collected: {FIGURE_UNAVAILABLE_COPY[figure.value.collected.reason]}</p>
            ) : null}
            <details>
              <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium hover:underline">How these figures are calculated</summary>
              <ul className="space-y-1 text-xs text-fg-muted" data-sources-notes="">
                <li>{SOURCES_BOOKINGS_NOTE}</li>
                <li>{SOURCES_NEW_CLIENTS_NOTE}</li>
                <li>{SOURCES_COLLECTED_NOTE}</li>
                <li>{SOURCES_NOT_RECORDED_NOTE}</li>
              </ul>
            </details>
          </>
        ) : (
          <p className="rounded-xl border border-line bg-surface p-4 text-sm text-fg" role="status" data-figure="src-table">{FIGURE_UNAVAILABLE_COPY[figure.reason]}</p>
        )}
      </section>

      <footer className="flex flex-wrap items-start justify-between gap-2 border-t border-line pt-3 text-xs text-fg-muted">
        <span>{currencyWord ?? "Currency not set"} · {view.timezone}</span>
        <p className="max-w-3xl">{ANALYTICS_ACCESS_NOTE}</p>
      </footer>
      <p className="sr-only">
        <PendingLink href={`${OVERVIEW_PATH}${base}`}>Back to the Overview</PendingLink>
      </p>
    </div>
  );
}
