import type { Service } from "@/lib/types/database";

export function isConsultationService(
  service: Pick<Service, "modality" | "name">,
): boolean {
  const modality = service.modality?.trim().toLowerCase() ?? "";
  if (modality === "consultation") return true;
  if (modality.length === 0 && service.name.toLowerCase().includes("consultation")) {
    return true;
  }
  return false;
}

export function isBookableByNewClient(
  service: Pick<Service, "modality" | "name" | "active"> | null | undefined,
): boolean {
  if (!service) return false;
  if (service.active !== true) return false;
  return isConsultationService(service);
}
