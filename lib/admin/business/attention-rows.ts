import "server-only";
import { attentionRows, type AttentionRow } from "../issues";
import { loadIssues } from "../issue-reads";

export async function loadAttentionRows(): Promise<{ rows: AttentionRow[]; unread: string[] }> {
  const { issues, unread } = await loadIssues();
  return { rows: attentionRows(issues), unread };
}
