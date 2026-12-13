import { FormattedDateTime } from "@/components/formatted-date-time";
import { createClient } from "@/lib/supabase/server";

const FIELD_LABELS: Record<string, string> = {
  preferred_name: "preferred name",
  pronouns: "pronouns",
  address: "address",
  emergency_contact_name: "emergency contact name",
  emergency_contact_phone: "emergency contact phone",
};
const RECENT_DAYS = 30;

export function describeChangedFields(fields: readonly string[]): string {
  const labels = fields.map((field) => FIELD_LABELS[field]).filter((label): label is string => Boolean(label));
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

export async function ClientPortalChanges({ clientId }: { clientId: string }) {
  const since = new Date(Date.now() - RECENT_DAYS * 86_400_000).toISOString();
  const { data, error } = await (await createClient())
    .from("client_profile_changes")
    .select("id, fields, changed_at")
    .eq("client_id", clientId)
    .gte("changed_at", since)
    .order("changed_at", { ascending: false })
    .limit(3);
  if (error || !data?.length) return null;
  return (
    <ul data-testid="profile-portal-changes" className="mb-3 flex flex-col gap-1 rounded-md bg-surface-sunken px-3 py-2 text-[12px] text-fg-muted">
      {data.map((change) => {
        const fields = describeChangedFields(change.fields as string[]);
        if (!fields) return null;
        return (
          <li key={change.id}>
            The client updated their {fields} in the portal on{" "}
            <FormattedDateTime iso={change.changed_at as string} format="date" />.
          </li>
        );
      })}
    </ul>
  );
}
