import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { CareShortcutsForm, type CareShortcutRow } from "./CareShortcutsForm";
import {
  createCareShortcutAction,
  renameCareShortcutAction,
  reorderCareShortcutsAction,
  setCareShortcutArchivedAction,
} from "./actions";

export default async function CareShortcutsSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();
  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can manage care shortcuts.</OwnerOnlyNotice>;
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("studio_care_shortcuts")
    .select("id, label, archived_at, updated_at, sort_order")
    .eq("studio_id", studio.id)
    .order("sort_order", { ascending: true })
    .limit(200);

  return (
    <div className="space-y-6">
      <section>
        <h2 tabIndex={-1} data-settings-heading className="text-lg font-semibold outline-hidden">Care shortcuts</h2>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          Care your studio gives often, such as &ldquo;Used HydraPlus post treatment&rdquo;. Shortcuts are offered on every chart. Nothing is recorded until the practitioner selects it and saves.
        </p>
      </section>
      {error ? (
        <p className="text-sm text-red-700 dark:text-red-400" data-testid="care-shortcuts-unavailable">Care shortcuts could not be loaded just now. Please reload the page.</p>
      ) : (
        <CareShortcutsForm
          rows={(data ?? []).map((r): CareShortcutRow => ({ id: r.id as string, label: r.label as string, archived: r.archived_at !== null, updatedAt: r.updated_at as string }))}
          create={createCareShortcutAction}
          rename={renameCareShortcutAction}
          setArchived={setCareShortcutArchivedAction}
          reorder={reorderCareShortcutsAction}
        />
      )}
    </div>
  );
}
