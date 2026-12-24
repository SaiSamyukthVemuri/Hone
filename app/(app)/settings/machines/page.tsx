import { machineModelLabel, registrableProfiles } from "@/lib/machines/display-name";
import { xcellRegistrationAllowed } from "@/lib/machines/xcell-registration-gate";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { requirePractitionerWithStudio } from "@/lib/supabase/queries";
import { listStudioMachines, publishedModesFor, type MachineDb } from "@/lib/machines/machine-queries";
import { listableProfiles } from "@/lib/machines/listable-profiles";
import { activeModes, activeProfiles, currentProfile } from "@/lib/machines/profile-contract";
import { catalogueForRuntime, sandboxXcellProEnabled } from "@/lib/machines/synthetic-profile";
import { registerMachineAction } from "../../clients/[id]/sessions/[sessionId]/machine-setup-actions";
import {
  MachineRegisterForm,
  type RegisterResult,
} from "@/components/machines/machine-register-form";
import { OwnerOnlyNotice } from "@/components/settings/view-heading";
import { StudioMachinesForm } from "@/components/machines/studio-machines-form";
import { readStudioMachineSwitches, studioMachineChartable, STUDIO_MACHINE_MODELS, XCELL_PRO_PROFILE_ID } from "@/lib/machines/studio-machine-settings";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";
import { saveStudioMachinesAction } from "./switch-actions";
import { XCELL_PUR_LABEL } from "@/lib/machines/legacy-machine";
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { isPublicationGated } from "@/lib/machines/published-offer";
import { machineAvailability } from "@/lib/machines/studio-machines-draft";
import type { StudioMachineRow } from "@/components/machines/studio-machines-form";
import { StudioDefaultMachineForm, type DefaultMachineUnit } from "@/components/machines/studio-default-machine-form";
import { readStudioDefaultUnit } from "@/lib/machines/studio-default-unit";
import { saveStudioDefaultMachineAction } from "./default-machine-actions";

export default async function MachineSettingsPage() {
  const { practitioner, studio } = await requirePractitionerWithStudio();

  if (practitioner.role !== "owner") {
    return <OwnerOnlyNotice>Only studio owners can register machines.</OwnerOnlyNotice>;
  }

  const switches = await readStudioMachineSwitches(studio.id, studioMachineRpc);
  const defaultUnit = await readDefaultMachine(studio.id, switches.kind === "on" ? switches.settings.enabled : null);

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
          defaultUnitName={defaultUnit?.units?.find((u) => u.deviceId === defaultUnit.unitId)?.displayName ?? null}
        />
      ) : switches.kind === "failed" ? (
        <p className="text-sm text-red-700 dark:text-red-400" data-testid="studio-machines-unavailable">Your machine settings could not be loaded just now. Please reload the page.</p>
      ) : null}

      {switches.kind !== "failed" && await registration(studio.id, switches.kind === "on" ? switches.settings.enabled : null)}

      {defaultUnit && <DefaultMachineSection {...defaultUnit} />}
    </div>
  );
}

type DefaultMachine = { units: DefaultMachineUnit[] | null; unitId: string | null; unitName: string | null };

async function readDefaultMachine(studioId: string, enabledModels: ReadonlyArray<string> | null): Promise<DefaultMachine | null> {
  const read = await readStudioDefaultUnit(studioId, studioMachineRpc);
  if (read.kind === "absent") return null;
  const db = (await createClient()) as unknown as MachineDb;
  const listed = await listStudioMachines(db, studioId);
  if (read.kind === "failed" || !listed.ok) return { units: null, unitId: null, unitName: null };
  const switched = new Set<string>(STUDIO_MACHINE_MODELS.map((m) => m.modelId));
  const units = listed.value
    .filter((m) => enabledModels === null || !switched.has(m.profileId) || enabledModels.includes(m.profileId))
    .map((m) => ({ deviceId: m.deviceId, displayName: m.displayName }));
  return { units, unitId: read.unitId, unitName: listed.value.find((m) => m.deviceId === read.unitId)?.displayName ?? null };
}

function DefaultMachineSection({ units, unitId, unitName }: DefaultMachine) {
  return (
    <section aria-labelledby="default-machine-heading" data-testid="studio-default-machine">
      <h3 id="default-machine-heading" className="text-sm font-semibold">
        Default machine
      </h3>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
        New treatments open on this machine unless you chose another in this visit. Treatments already charted keep their machine.
      </p>
      {units === null ? (
        <p className="mt-2 text-sm text-red-700 dark:text-red-400" data-testid="studio-default-machine-unavailable">
          Your default machine could not be loaded just now. Please reload the page.
        </p>
      ) : (
        <StudioDefaultMachineForm
          units={units}
          initial={unitId}
          initialName={unitName}
          save={saveStudioDefaultMachineAction}
        />
      )}
    </section>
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

const switchName = (modelId: string) => STUDIO_MACHINE_MODELS.find((m) => m.modelId === modelId)?.name ?? "This machine";

function turnOnFirst(modelIds: readonly string[]): string {
  const names = modelIds.map(switchName);
  if (names.length === 1) return `${names[0]} is off. Turn it on above first, then press Save changes.`;
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are off. Turn one on above first, then press Save changes.`;
}

async function registration(studioId: string, enabled: readonly string[] | null) {
  const db = (await createClient()) as unknown as MachineDb;
  const catalogue = catalogueForRuntime(process.env, studioId);
  const active = activeProfiles(catalogue);
  const published = new Map<string, readonly string[] | null>();
  let checkFailed = false;
  for (const p of active) {
    const res = await publishedModesFor(db, p.profileId, p.version);
    if (!res.ok) checkFailed = true;
    published.set(`${p.profileId}@${p.version}`, res.ok ? res.value : null);
  }
  const listed = await listStudioMachines(db, studioId);
  const isOff = (modelId: string) => enabled !== null && !enabled.includes(modelId);
  const registrable = registrableProfiles(
    listableProfiles(active, (p) => published.get(`${p.profileId}@${p.version}`) ?? null),
    listed.ok ? listed.value : [],
    await xcellRegistrationAllowed(studioId),
  );
  const off = STUDIO_MACHINE_MODELS.map((m) => m.modelId).filter((id) => isOff(id) && registrable.some((p) => p.profileId === id));
  const models = registrable.filter((p) => !isOff(p.profileId)).map((p) => ({
    profileId: p.profileId,
    label: machineModelLabel(p),
  }));
  const xcellOffered = models.some((m) => m.profileId === XCELL_PUR_PROFILE_ID);

  async function register(input: {
    profileId: string;
    displayName: string;
  }): Promise<RegisterResult> {
    "use server";
    const here = (await requirePractitionerWithStudio()).studio.id;
    const now = await readStudioMachineSwitches(here, studioMachineRpc);
    if (now.kind === "failed") return { ok: false, error: "Your machine settings could not be checked just now. Please try again." };
    if (now.kind === "on" && now.settings.enabled.every((id) => id !== input.profileId)) return { ok: false, error: turnOnFirst([input.profileId]) };
    const res = await registerMachineAction({
      profileId: input.profileId,
      displayName: input.displayName,
    });
    if (res.ok) revalidatePath("/settings/machines");
    return { ok: res.ok, error: res.ok ? undefined : res.error };
  }

  return (
    <>
      <section aria-labelledby="register-heading">
        <h3 id="register-heading" className="text-sm font-semibold">
          Register a machine
        </h3>
        {enabled !== null ? (
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Turning on a Senior or Junior already adds one. Register here only if you have another.{xcellOffered ? " An xCell works without registering." : ""}
          </p>
        ) : null}
        {off.length > 0 ? (
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400" data-testid="machine-register-off">{turnOnFirst(off)}</p>
        ) : null}
        {models.length > 0 || off.length === 0 ? (
          <div className="mt-3">
            <MachineRegisterForm models={models} fixedNames={{ [XCELL_PUR_PROFILE_ID]: XCELL_PUR_LABEL }} register={register} contractCheckFailed={checkFailed && models.length === 0} />
          </div>
        ) : null}
      </section>

      <section aria-labelledby="registered-heading">
        <h3 id="registered-heading" className="text-sm font-semibold">
          Registered machines
        </h3>
        {!listed.ok ? (
          <p className="mt-2 text-sm text-red-700 dark:text-red-400">
            {listed.error}
          </p>
        ) : listed.value.length === 0 ? (
          <p
            className="mt-2 text-sm text-neutral-600 dark:text-neutral-400"
            data-testid="machine-registered-none"
          >
            No machines registered yet.
          </p>
        ) : (
          <ul className="mt-2 space-y-1 text-sm" data-testid="machine-registered-list">
            {listed.value.map((m) => (
              <li key={m.deviceId}>{m.displayName}{isOff(m.profileId) ? " (off)" : ""}</li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
