import { loadAttentionRows } from "@/lib/admin/business/attention-rows";

export async function AttentionBadge() {
  const count = await loadAttentionRows().then(({ rows }) => rows.length, () => null);
  if (!count) return null;
  return <span className="rounded bg-danger-surface px-[0.6875rem] text-xs font-bold leading-[1.5625rem] text-danger-fg">{count}<span className="sr-only"> need attention</span></span>;
}
