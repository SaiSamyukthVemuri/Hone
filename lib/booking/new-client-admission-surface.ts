import type { NewClientAdmissionMode } from "@/lib/booking/new-client-admission";

export type PublicNewClientSurface =
  | "booking_form"
  | "waitlist_journey"
  | "closed_notice"
  | "unknown_notice"
  | "setup_notice";

export function publicNewClientSurface(input: {
  mode: NewClientAdmissionMode | "unknown";
  structurallyBookable: boolean;
}): PublicNewClientSurface {
  switch (input.mode) {
    case "closed":
      return "closed_notice";
    case "unknown":
      return "unknown_notice";
    case "waitlist":
      return "waitlist_journey";
    case "open":
      return input.structurallyBookable ? "booking_form" : "setup_notice";
  }
}

export type PublicBookFormSurface =
  | "chooser"
  | "existing_no_services"
  | "existing_unavailable"
  | "existing_portal"
  | "closed_notice"
  | "unknown_notice"
  | "waitlist_journey"
  | "no_services_notice"
  | "booking_form";

export function publicBookFormSurface(input: {
  clientType: "new" | "existing" | null;
  newClientAdmission: NewClientAdmissionMode | "unknown";
  servicesCount: number;
  structurallyBookable: boolean;
}): PublicBookFormSurface {
  if (input.clientType == null) return "chooser";

  if (input.clientType === "existing") {
    if (input.servicesCount === 0) return "existing_no_services";
    if (!input.structurallyBookable) return "existing_unavailable";
    return "existing_portal";
  }

  switch (input.newClientAdmission) {
    case "closed":
      return "closed_notice";
    case "unknown":
      return "unknown_notice";
    case "waitlist":
      return "waitlist_journey";
    case "open":
      return input.servicesCount === 0 ? "no_services_notice" : "booking_form";
  }
}

export type PublicBookingProgress = { step: 1 | 2 | 3; total: 3; label: string };

export function publicBookingProgress(
  surface: PublicBookFormSurface,
  booked: boolean,
): PublicBookingProgress | null {
  if (booked) return { step: 3, total: 3, label: "Booked" };
  if (surface === "chooser") return { step: 1, total: 3, label: "About you" };
  if (surface === "booking_form") {
    return { step: 2, total: 3, label: "Choose a time and add your details" };
  }
  return null;
}
