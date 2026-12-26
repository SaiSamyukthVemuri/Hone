import type { Service } from "@/lib/types/database";
import { KNOWN_MODALITIES } from "@/lib/types/database";

export type ServiceMenuItem = Pick<
  Service,
  "id" | "name" | "modality" | "sort_order" | "default_duration_minutes" | "price_cents"
>;

export type ServiceModalityGroup = {
  modality: string | null;
  label: string;
  services: ServiceMenuItem[];
};

const OTHER_KEY = "__other__";
const PREFERRED_ORDER: ReadonlyArray<string> = [
  "consultation",
  "electrolysis",
  "laser",
];

function modalityKey(s: ServiceMenuItem): string {
  if (s.modality && s.modality.trim().length > 0) return s.modality;
  if (
    typeof s.name === "string" &&
    s.name.toLowerCase().includes("consultation")
  ) {
    return "consultation";
  }
  return OTHER_KEY;
}

function labelFor(modality: string): string {
  if (modality === OTHER_KEY) return "Other";
  const known = KNOWN_MODALITIES.find((m) => m.value === modality);
  if (known) return known.label;
  return modality.charAt(0).toUpperCase() + modality.slice(1);
}

export function groupServicesByModality(
  services: ReadonlyArray<ServiceMenuItem>,
): ServiceModalityGroup[] {
  const groups = new Map<string, ServiceMenuItem[]>();
  for (const s of services) {
    const key = modalityKey(s);
    const bucket = groups.get(key);
    if (bucket) bucket.push(s);
    else groups.set(key, [s]);
  }

  for (const arr of groups.values()) {
    arr.sort((a, b) => {
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      if (a.default_duration_minutes !== b.default_duration_minutes) {
        return a.default_duration_minutes - b.default_duration_minutes;
      }
      return a.name.localeCompare(b.name);
    });
  }

  const seen = new Set<string>();
  const ordered: ServiceModalityGroup[] = [];

  for (const m of PREFERRED_ORDER) {
    if (groups.has(m)) {
      ordered.push({ modality: m, label: labelFor(m), services: groups.get(m)! });
      seen.add(m);
    }
  }

  const customs = Array.from(groups.keys())
    .filter((k) => k !== OTHER_KEY && !seen.has(k))
    .sort((a, b) => a.localeCompare(b));
  for (const k of customs) {
    ordered.push({ modality: k, label: labelFor(k), services: groups.get(k)! });
  }

  if (groups.has(OTHER_KEY)) {
    ordered.push({
      modality: null,
      label: "Other",
      services: groups.get(OTHER_KEY)!,
    });
  }

  return ordered;
}

function priceTail(s: ServiceMenuItem): string {
  return s.price_cents != null ? ` · $${(s.price_cents / 100).toFixed(0)}` : "";
}

export function formatServiceDetail(s: ServiceMenuItem): string {
  return `${s.default_duration_minutes} min${priceTail(s)}`;
}

export function formatServiceLabel(s: ServiceMenuItem): string {
  const duration = `${s.default_duration_minutes} min`;
  const price = priceTail(s);

  if (s.modality === "electrolysis") {
    return `${duration}${price}`;
  }
  if (s.modality === "laser") {
    return `${s.name}${price}`;
  }
  return `${s.name} · ${duration}${price}`;
}
