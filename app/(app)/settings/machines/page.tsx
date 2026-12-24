import { machineModelLabel } from "@/lib/machines/display-name";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { listStudioMachines, publishedModesFor, type MachineDb } from "@/lib/machines/machine-queries";
import { activeModes, currentProfile } from "@/lib/machines/profile-contract";
import { catalogueForRuntime, sandboxXcellProEnabled } from "@/lib/machines/synthetic-profile";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { StudioMachinesForm } from "@/components/machines/studio-machines-form";
import { readStudioMachineSwitches, studioMachineChartable, STUDIO_MACHINE_MODELS, XCELL_PRO_PROFILE_ID } from "@/lib/machines/studio-machine-settings";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";
import { saveStudioMachinesAction } from "./switch-actions";
import { isPublicationGated } from "@/lib/machines/published-offer";
import { machineAvailability } from "@/lib/machines/studio-machines-draft";
import type { StudioMachineRow } from "@/components/machines/studio-machines-form";

export default async function MachineSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();

  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can register machines.</OwnerOnlyNotice>;
  }

  const switches = await readStudioMachineSwitches(studio.id, studioMachineRpc);

  return (
    <div className="space-y-6">
      <section>
        <h2 tabIndex={-1} data-settings-heading className="text-lg font-semibold outline-none">Machines</h2>
        {switches.kind !== "off" ? (
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">Turn machines on or off for new treatments and choose your studio default. Treatments already charted keep the machine they were charted with.</p>
        ) : null}
      </section>

      {switches.kind === "on" ? (
        <StudioMachinesForm
          models={await studioMachineRows(studio.id)}
          initial={{ enabled: [...switches.settings.enabled], defaultModel: switches.settings.defaultModel }}
          save={saveStudioMachinesAction}
        />
      ) : switches.kind === "failed" ? (
        <p className="text-sm text-red-700 dark:text-red-400" data-testid="studio-machines-unavailable">Your machine settings could not be loaded just now. Please reload the page.</p>
      ) : (
        <p className="text-sm text-neutral-600 dark:text-neutral-400" data-testid="studio-machines-off">Machine settings are not available for this studio yet.</p>
      )}
    </div>
  );
}

async function studioMachineRows(studioId: string): Promise<StudioMachineRow[]> {
  const db = (await createClient()) as unknown as MachineDb;
  const catalogue = catalogueForRuntime(process.env, studioId);
  const sandboxPro = sandboxXcellProEnabled(studioId);
  const listed = await listStudioMachines(db, studioId);
  const units = listed.ok ? listed.value : [];
  return Promise.all(STUDIO_MACHINE_MODELS.map(async (m) => {
    const chartable = studioMachineChartable(m, sandboxPro);
    const profile = chartable ? currentProfile(catalogue, m.modelId) : undefined;
    const gated = profile !== undefined && isPublicationGated(profile);
    let published: readonly string[] | null = null;
    if (gated) {
      const res = await publishedModesFor(db, profile.profileId, profile.version);
      published = res.ok ? res.value : null;
    }
    const modes = gated ? activeModes(profile).map((mode) => ({ key: mode.key, label: mode.nativeLabel })) : [];
    const availability = machineAvailability({ chartable, gated, published, modes });
    const name = profile?.profileId === XCELL_PRO_PROFILE_ID ? machineModelLabel(profile) : m.name;
    return { modelId: m.modelId, group: m.fields === "xcell" ? "xCell" : "3G", name, ...availability, several: units.filter((u) => u.profileId === m.modelId).length > 1 };
  }));
}
