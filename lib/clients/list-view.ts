import type { ClientStatus } from "@/lib/clients/status";

export type ClientListView = ClientStatus;

export const CLIENT_LIST_VIEWS: ReadonlyArray<{
  value: ClientListView;
  label: string;
}> = [
  { value: "active", label: "Active clients" },
  { value: "paused", label: "Paused clients" },
  { value: "archived", label: "Archived clients" },
];

export function parseClientListView(
  raw: string | string[] | undefined,
): ClientListView {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "archived" || value === "paused" ? value : "active";
}

export function clientListViewHref(view: ClientListView): string {
  return `/clients?view=${view}`;
}

export function clientListViewSummary(view: ClientListView, count: number): string {
  if (view === "active") {
    return count === 0 ? "No clients yet." : `${count} ${count === 1 ? "client" : "clients"}`;
  }
  if (view === "paused") return count === 0 ? "No paused clients." : `${count} paused`;
  return count === 0 ? "No archived clients." : `${count} archived`;
}
