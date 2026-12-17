export type ClientListView = "active" | "archived";

export const CLIENT_LIST_VIEWS: ReadonlyArray<{
  value: ClientListView;
  label: string;
}> = [
  { value: "active", label: "Active clients" },
  { value: "archived", label: "Archived clients" },
];

export function parseClientListView(
  raw: string | string[] | undefined,
): ClientListView {
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value === "archived" ? "archived" : "active";
}

export function clientListViewHref(view: ClientListView): string {
  return `/clients?view=${view}`;
}

export function clientListViewSummary(view: ClientListView, count: number): string {
  if (view === "active") {
    return count === 0 ? "No clients yet." : `${count} ${count === 1 ? "client" : "clients"}`;
  }
  return count === 0 ? "No archived clients." : `${count} archived`;
}
