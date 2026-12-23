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
import { XCELL_PUR_PROFILE_ID } from "@/lib/machines/xcell-pur";
import { studioMachineRpc } from "@/lib/machines/studio-machine-rpc";
import { saveStudioMachinesAction } from "./switch-actions";
import { isPublicationGated } from "@/lib/machines/published-offer";
import { machineAvailability } from "@/lib/machines/studio-machines-draft";
import type { StudioMachineRow } from "@/components/machines/studio-machines-form";
import { StudioDefaultMachineForm } from "@/components/machines/studio-default-machine-form";
import { readStudioDefaultUnit } from "@/lib/machines/studio-default-unit";
import { saveStudioDefaultMachineAction } from "./default-machine-actions";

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
      ) : null}

      {switches.kind === "on" && switches.settings.enabled.includes(XCELL_PUR_PROFILE_ID) ? await xcellRegistration(studio.id) : null}
      {switches.kind === "off" && await legacyRegistration(studio.id)}

      {await defaultMachineSection(studio.id, switches.kind === "on" ? switches.settings.enabled : null)}
    </div>
  );
}

async function defaultMachineSection(studioId: string, enabledModels: ReadonlyArray<string> | null) {
  const read = await readStudioDefaultUnit(studioId, studioMachineRpc);
  if (read.kind === "absent") return null;
  const db = (await createClient()) as unknown as MachineDb;
  const listed = await listStudioMachines(db, studioId);
  const switched = new Set<string>(STUDIO_MACHINE_MODELS.map((m) => m.modelId));
  const units = listed.ok
    ? listed.value
        .filter((m) => enabledModels === null || !switched.has(m.profileId) || enabledModels.includes(m.profileId))
        .map((m) => ({ deviceId: m.deviceId, displayName: m.displayName }))
    : [];
  return (
    <section aria-labelledby="default-machine-heading" data-testid="studio-default-machine">
      <h3 id="default-machine-heading" className="text-sm font-semibold">
        Default machine
      </h3>
      <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
        New treatments open on this machine unless you chose another in this visit. Treatments already charted keep their machine.
      </p>
      {read.kind === "failed" || !listed.ok ? (
        <p className="mt-2 text-sm text-red-700 dark:text-red-400" data-testid="studio-default-machine-unavailable">
          Your default machine could not be loaded just now. Please reload the page.
        </p>
      ) : (
        <StudioDefaultMachineForm
          units={units}
          initial={read.unitId}
          initialName={listed.value.find((m) => m.deviceId === read.unitId)?.displayName ?? null}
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
    return { modelId: m.modelId, group: m.fields === "xcell" ? "XCell" : "3G", name, ...availability };
  }));
}

async function legacyRegistration(studioId: string) {
  const { models, listed, checkFailed, register } = await registration(studioId);
  return (
    <>
      <section aria-labelledby="register-heading">
        <h3 id="register-heading" className="text-sm font-semibold">
          Register a machine
        </h3>
        <div className="mt-3">
          <MachineRegisterForm models={models} register={register} contractCheckFailed={checkFailed && models.length === 0} />
        </div>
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
              <li key={m.deviceId}>{m.displayName}</li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

async function xcellRegistration(studioId: string) {
  const { models, listed, register } = await registration(studioId);
  const registered = listed.ok && listed.value.some((m) => m.profileId === XCELL_PUR_PROFILE_ID);
  const xcell = models.filter((m) => m.profileId === XCELL_PUR_PROFILE_ID);
  if (!registered && xcell.length === 0) return null;
  return (
    <section aria-labelledby="xcell-registration-heading" data-testid="xcell-registration">
      <h3 id="xcell-registration-heading" className="text-sm font-semibold">
        Your XCell
      </h3>
      {!listed.ok ? (
        <p className="mt-2 text-sm text-red-700 dark:text-red-400">{listed.error}</p>
      ) : registered ? (
        <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400" data-testid="xcell-registered">
          Registered. New treatment areas can start on it.
        </p>
      ) : (
        <>
          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
            If your studio has an XCell, register it so new treatment areas can start on it.
          </p>
          <div className="mt-3">
            <MachineRegisterForm models={xcell} register={register} fixedName={xcell[0]!.label} />
          </div>
        </>
      )}
    </section>
  );
}

async function registration(studioId: string) {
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
  const models = registrableProfiles(
    listableProfiles(active, (p) => published.get(`${p.profileId}@${p.version}`) ?? null),
    listed.ok ? listed.value : [],
    await xcellRegistrationAllowed(studioId),
  ).map((p) => ({
    profileId: p.profileId,
    label: machineModelLabel(p),
  }));

  async function register(input: {
    profileId: string;
    displayName: string;
  }): Promise<RegisterResult> {
    "use server";
    const res = await registerMachineAction({
      profileId: input.profileId,
      displayName: input.displayName,
    });
    if (res.ok) revalidatePath("/settings/machines");
    return { ok: res.ok, error: res.ok ? undefined : res.error };
  }

  return { models, listed, checkFailed, register };
}
