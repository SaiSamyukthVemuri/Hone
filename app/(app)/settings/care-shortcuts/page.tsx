import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { CareShortcutsForm } from "./CareShortcutsForm";
import { ARCHIVED_SHOWN, loadCareShortcutRows } from "@/lib/sessions/care-shortcut-rows";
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
  const loaded = await loadCareShortcutRows(await createClient(), studio.id).catch(() => null);

  return (
    <div className="space-y-6">
      <section>
        <h2 tabIndex={-1} data-settings-heading className="text-lg font-semibold outline-hidden">Care shortcuts</h2>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          Care your studio gives often, such as &ldquo;Used HydraPlus post treatment&rdquo;. Shortcuts are offered on every chart. Nothing is recorded until the practitioner selects it and saves.
        </p>
      </section>
      {!loaded ? (
        <p className="text-sm text-red-700 dark:text-red-400" data-testid="care-shortcuts-unavailable">Care shortcuts could not be loaded just now. Please reload the page.</p>
      ) : (
        <CareShortcutsForm
          rows={loaded.rows}
          create={createCareShortcutAction}
          rename={renameCareShortcutAction}
          setArchived={setCareShortcutArchivedAction}
          reorder={reorderCareShortcutsAction}
        />
      )}
      {loaded?.archivedTruncated && (
        <p className="text-xs text-neutral-500" data-testid="care-shortcuts-archive-truncated">
          Showing the {ARCHIVED_SHOWN} most recently archived shortcuts.
        </p>
      )}
    </div>
  );
}
