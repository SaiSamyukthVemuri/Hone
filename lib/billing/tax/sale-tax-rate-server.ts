import "server-only";
import { createAdminClient } from "@/lib/supabase/admin-server";
import { loadAppointmentSaleTax, type AppointmentSaleTax } from "@/lib/billing/tax/sale-tax-rate";

export async function getAppointmentSaleTax(studioId: string, appointmentId: string | null): Promise<AppointmentSaleTax> {
  return loadAppointmentSaleTax(createAdminClient(), studioId, appointmentId);
}
