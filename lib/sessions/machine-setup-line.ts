export type MachineSetupReading = { label: string; value: string };
export type MachineSetupSummary = { machine: string | null; readings: MachineSetupReading[] };
export type MachineSetupRead = MachineSetupSummary | "unavailable";

export const MACHINE_SETUP_UNAVAILABLE_COPY = "Machine settings couldn't be read. Open the session to see them.";

export function machineSetupLine(setup: MachineSetupRead, minutes?: number | null): string {
  if (setup === "unavailable") return MACHINE_SETUP_UNAVAILABLE_COPY;
  const parts: string[] = [];
  if (setup.machine) parts.push(setup.machine);
  for (const r of setup.readings) parts.push(`${r.label} ${r.value}`);
  if (minutes !== null && minutes !== undefined) parts.push(`${minutes} min`);
  return parts.join(" - ");
}
