let counter = 0;
export function uniqueMachineName(prefix = "Room"): string {
  counter += 1;
  return `${prefix} ${counter}-${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
}
