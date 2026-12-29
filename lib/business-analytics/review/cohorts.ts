import { SOURCE_ROWS, sourceKeyOf, type SourceKey } from "../sources-model";
import { daysBetween } from "../period";

export const HORIZONS = [30, 60, 90, 180, 365] as const;
export type Horizon = (typeof HORIZONS)[number];

type CompletedVisit = {
  clientId: string;
  date: string;
  source: string | null;
  keptCents: number | null;
};

export type Channel = {
  source: SourceKey;
  label: string;
  clients: number;
  windows: { days: Horizon; observed: number; returned: number; totalCents: number | null }[];
};

export function acquisitionChannels(visits: readonly CompletedVisit[], month: string, today: string): Channel[] {
  const rows: Channel[] = SOURCE_ROWS.map(({ key, label }) => ({
    source: key, label, clients: 0,
    windows: HORIZONS.map(days => ({ days, observed: 0, returned: 0, totalCents: 0 })),
  }));
  const channels = new Map(rows.map(row => [row.source, row]));
  const clients = new Map<string, { first: string; channel: Channel; returned: boolean }>();
  for (const v of visits) {
    let client = clients.get(v.clientId);
    if (!client) {
      const channel = channels.get(sourceKeyOf(v.source))!;
      client = { first: v.date, channel, returned: false };
      clients.set(v.clientId, client);
      if (!v.date.startsWith(month + "-")) continue;
      channel.clients++;
    }
    if (!client.first.startsWith(month + "-")) continue;
    const age = daysBetween(client.first, today);
    const elapsed = daysBetween(client.first, v.date);
    for (const w of client.channel.windows) {
      if (age < w.days || elapsed >= w.days) continue;
      if (!client.returned && elapsed > 0) w.returned++;
      const total = w.totalCents === null || v.keptCents === null ? null : w.totalCents + v.keptCents;
      w.totalCents = Number.isSafeInteger(total) ? total : null;
    }
    if (elapsed > 0) client.returned = true;
  }
  for (const { first, channel } of clients.values()) {
    if (!first.startsWith(month + "-")) continue;
    const age = daysBetween(first, today);
    for (const w of channel.windows) if (age >= w.days) w.observed++;
  }
  for (const row of rows) {
    for (const w of row.windows) if (!w.observed) w.totalCents = null;
  }
  return rows;
}

export function channelEconomics(row: Channel, days: Horizon, spend: string) {
  const w = row.windows.find(window => window.days === days)!;
  const amount = spend.trim();
  const [whole, fraction = ""] = amount.split(".");
  const valid = /^\d{1,9}(\.\d{1,2})?$/.test(amount);
  const cost = valid ? Number(whole) * 100 + Number(fraction.padEnd(2, "0")) : null;
  const total = row.clients === 0 ? 0 : w.totalCents;
  const margin = total === null || cost === null || w.observed !== row.clients ? null : total - cost;
  return {
    ...w,
    invalid: amount !== "" && !valid,
    perClient: total === null || !w.observed ? null : Math.round(total / w.observed),
    acquisitionCost: cost === null || !row.clients ? null : Math.round(cost / row.clients),
    afterSpend: margin,
    returnPercent: margin === null || !cost ? null : Math.round(100 * (margin / cost)),
  };
}
