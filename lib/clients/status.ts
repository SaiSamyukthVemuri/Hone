export type ClientStatus = "active" | "paused" | "archived";

export const CLIENT_STATUS_LABEL: Readonly<Record<ClientStatus, string>> = {
  active: "Active",
  paused: "Paused",
  archived: "Archived",
};

export function clientStatus(c: { archived_at: string | null; paused_at?: string | null }): ClientStatus {
  if (c.archived_at != null) return "archived";
  if (c.paused_at != null) return "paused";
  return "active";
}
