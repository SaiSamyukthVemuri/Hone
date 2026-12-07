const SERVICE_PALETTE: ReadonlyArray<string> = [
  "bg-amber-100 text-amber-900 border-l-amber-500 dark:bg-amber-950/50 dark:text-amber-100 dark:border-l-amber-500",
  "bg-emerald-200 text-emerald-900 border-l-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-100 dark:border-l-emerald-400",
  "bg-teal-100 text-teal-900 border-l-teal-500 dark:bg-teal-950/50 dark:text-teal-100 dark:border-l-teal-500",
  "bg-sky-100 text-sky-900 border-l-sky-500 dark:bg-sky-950/50 dark:text-sky-100 dark:border-l-sky-500",
  "bg-indigo-200 text-indigo-900 border-l-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-100 dark:border-l-indigo-400",
  "bg-violet-100 text-violet-900 border-l-violet-500 dark:bg-violet-950/50 dark:text-violet-100 dark:border-l-violet-500",
  "bg-orange-200 text-orange-900 border-l-orange-600 dark:bg-orange-950/60 dark:text-orange-100 dark:border-l-orange-400",
  "bg-lime-100 text-lime-900 border-l-lime-600 dark:bg-lime-950/50 dark:text-lime-100 dark:border-l-lime-400",
  "bg-fuchsia-200 text-fuchsia-900 border-l-fuchsia-600 dark:bg-fuchsia-950/60 dark:text-fuchsia-100 dark:border-l-fuchsia-400",
  "bg-slate-200 text-slate-900 border-l-slate-600 dark:bg-slate-800/70 dark:text-slate-100 dark:border-l-slate-400",
];

const NEUTRAL_FALLBACK =
  "bg-neutral-100 text-neutral-800 border-l-neutral-400 dark:bg-neutral-800/60 dark:text-neutral-100 dark:border-l-neutral-500";

export const SERVICE_COLOR_KEYS = [
  "amber",
  "emerald",
  "teal",
  "sky",
  "indigo",
  "violet",
  "orange",
  "lime",
  "fuchsia",
  "slate",
] as const;
export type ServiceColorKey = (typeof SERVICE_COLOR_KEYS)[number];

export const SERVICE_COLOR_KEYS_0153 = [
  "amber",
  "emerald",
  "teal",
  "sky",
  "indigo",
  "violet",
] as const;

const SERVICE_COLOR_CLASSES: Record<ServiceColorKey, string> = Object.fromEntries(
  SERVICE_COLOR_KEYS.map((key, i) => [key, SERVICE_PALETTE[i]]),
) as Record<ServiceColorKey, string>;

export function isServiceColorKey(value: unknown): value is ServiceColorKey {
  return (
    typeof value === "string" &&
    (SERVICE_COLOR_KEYS as readonly string[]).includes(value)
  );
}

export function serviceColorClasses(
  colorKey: string | null | undefined,
): string {
  return isServiceColorKey(colorKey)
    ? SERVICE_COLOR_CLASSES[colorKey]
    : NEUTRAL_FALLBACK;
}

export function appointmentCardClasses(
  service:
    | { id?: string | null; name?: string | null; calendar_color?: string | null }
    | null
    | undefined,
): string {
  if (!service) return NEUTRAL_FALLBACK;
  if (service.calendar_color === undefined || service.calendar_color === null) {
    return serviceCardClasses(service.id ?? null, service.name ?? null);
  }
  return serviceColorClasses(service.calendar_color);
}

const LEGACY_HASH_PALETTE_LENGTH = SERVICE_COLOR_KEYS_0153.length;

function hashStringToIndex(input: string, modulo: number): number {
  let h = 5381;
  for (let i = 0; i < input.length; i++) {
    h = (h * 33) ^ input.charCodeAt(i);
  }
  return Math.abs(h) % modulo;
}

export function serviceCardClasses(
  serviceId: string | null | undefined,
  serviceName: string | null | undefined,
): string {
  const key = (serviceId ?? serviceName ?? "").trim();
  if (key.length === 0) return NEUTRAL_FALLBACK;
  const idx = hashStringToIndex(key, LEGACY_HASH_PALETTE_LENGTH);
  return SERVICE_PALETTE[idx] ?? NEUTRAL_FALLBACK;
}
