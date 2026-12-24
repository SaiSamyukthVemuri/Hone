import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { isAdmin } from "@/lib/admin";
import {
  getRecentAdminActionEvents,
  type AdminActionEventRow,
} from "@/lib/audit/admin-actions";
import { FormattedDateTime } from "@/components/formatted-date-time";

export const dynamic = "force-dynamic";

function outcomeClass(outcome: string): string {
  if (outcome === "succeeded") return "text-success-fg";
  if (outcome === "failed" || outcome === "blocked")
    return "text-danger-fg";
  return "text-fg-muted";
}

function metaSummary(metadata: AdminActionEventRow["metadata"]): string {
  const parts = Object.entries(metadata ?? {})
    .filter(([, v]) => v != null && typeof v !== "object")
    .map(([k, v]) => `${k}: ${String(v)}`);
  return parts.length ? parts.join(" · ") : "None";
}

export default async function AdminAuditPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || !isAdmin(user)) {
    redirect("/no-access");
  }

  const events = await getRecentAdminActionEvents(50);

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-4 p-6">
      <div>
        <h1 className="text-lg font-semibold">Admin action audit</h1>
        <p className="mt-1 text-sm text-fg-muted">
          The {events.length} most recent operator actions (append-only), with
          each studio owner&apos;s answer to a support request. Records who did what, to which studio/resource, when, and the outcome. Safe
          metadata only, no tokens, secrets, card data, URLs, or clinical/intake
          content.
        </p>
      </div>

      {events.length === 0 ? (
        <p className="text-sm text-fg-muted">
          No admin action events recorded yet.
        </p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-line text-xs uppercase tracking-wide text-fg-muted">
              <tr>
                <th className="px-3 py-2">When</th>
                <th className="px-3 py-2">Actor</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Outcome</th>
                <th className="px-3 py-2">Studio</th>
                <th className="px-3 py-2">Target</th>
                <th className="px-3 py-2">Detail</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr
                  key={e.id}
                  className="border-b border-line last:border-0"
                >
                  <td className="whitespace-nowrap px-3 py-2 text-xs text-fg-muted">
                    <FormattedDateTime iso={e.createdAt} />
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {e.actorEmail ?? e.actorUserId ?? "Unknown"}
                  </td>
                  <td className="px-3 py-2">{e.action}</td>
                  <td className={`px-3 py-2 font-medium ${outcomeClass(e.outcome)}`}>
                    {e.outcome}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-fg-muted">
                    {e.studioId ? `${e.studioId.slice(0, 8)}…` : "None"}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs text-fg-muted">
                    {e.targetType}
                    {e.targetId ? `:${e.targetId.slice(0, 8)}…` : ""}
                  </td>
                  <td className="px-3 py-2 text-xs text-fg-muted">
                    {metaSummary(e.metadata)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
