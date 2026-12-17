export type HistoryAuthor = { user_id: string | null; display_name: string };

export function authorName(authorId: string | null, team: ReadonlyArray<HistoryAuthor>): string | null {
  if (!authorId) return null;
  return team.find((p) => p.user_id === authorId)?.display_name ?? "A former team member";
}

export function versionWhen(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
}

export type HistoryEntry = {
  id: string;
  version: number;
  state: "draft" | "published" | "superseded";
  source: "edit" | "restore_default" | "revert";
  when: string;
  by: string | null;
};

export type BrandingHistoryEntry = { revision: number; when: string; by: string | null };

export function versionLabel(e: Pick<HistoryEntry, "version" | "source">): string {
  if (e.source === "restore_default") return `Version ${e.version}: Hone's default`;
  if (e.source === "revert") return `Version ${e.version}: an earlier version, brought back`;
  return `Version ${e.version}`;
}
