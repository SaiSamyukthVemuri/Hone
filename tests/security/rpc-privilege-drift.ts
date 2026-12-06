export const ENGINE_ONLY_RPCS: readonly string[] = ["has_studio_permission"];

export function rpcPrivilegeDrift(
  names: readonly string[],
  live: Readonly<Record<string, string>>,
  recorded: Readonly<Record<string, string>>,
  engineOnly: readonly string[] = ENGINE_ONLY_RPCS,
): string[] {
  return names
    .filter((n) => !(engineOnly.includes(n) && live[n] === "ABSENT") && live[n] !== recorded[n])
    .map((n) => `${n}: recorded ${recorded[n]}, database ${live[n]}`);
}
