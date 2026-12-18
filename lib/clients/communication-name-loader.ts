import { clientCommunicationName } from "@/lib/clients/identity";
import { preferredNameColumn, readWithPreferredName } from "@/lib/clients/preferred-name-read";
import { loadTreatmentTimeNameFields } from "@/lib/treatment-time/client-first-name";

export const COMMUNICATION_NAME_READ_TIMEOUT_MS = 2500;

async function withTimeout<T>(work: Promise<T>, fallback: T, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function loadCommunicationName(
  admin: unknown,
  studioId: string,
  clientId: string | null | undefined,
  storedName: string,
  timeoutMs: number = COMMUNICATION_NAME_READ_TIMEOUT_MS,
): Promise<string> {
  if (!clientId) return storedName;
  return withTimeout(
    loadTreatmentTimeNameFields(admin, studioId, clientId, storedName).then((f) => clientCommunicationName(f)),
    storedName,
    timeoutMs,
  );
}

type AppointmentClientRead = {
  from: (table: string) => {
    select: (columns: string) => {
      eq: (column: string, value: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => PromiseLike<{
            data: { client?: { name?: string | null; preferred_name?: string | null } | { name?: string | null; preferred_name?: string | null }[] | null } | null;
            error: { code?: string | null; message?: string | null } | null;
          }>;
        };
      };
    };
  };
};

export async function loadCommunicationNameForAppointment(
  admin: unknown,
  studioId: string,
  appointmentId: string,
  storedName: string | null,
  timeoutMs: number = COMMUNICATION_NAME_READ_TIMEOUT_MS,
): Promise<string | null> {
  if (!storedName) return storedName;
  return withTimeout<string | null>(
    (async () => {
      const { data, error } = await readWithPreferredName((includePreferred) =>
        (admin as AppointmentClientRead)
          .from("appointments")
          .select(`client:clients(${preferredNameColumn(includePreferred)}name)`)
          .eq("id", appointmentId)
          .eq("studio_id", studioId)
          .maybeSingle(),
      );
      if (error || !data) return storedName;
      const client = Array.isArray(data.client) ? data.client[0] : data.client;
      if (!client) return storedName;
      return clientCommunicationName({ name: storedName, preferred_name: client.preferred_name ?? null });
    })(),
    storedName,
    timeoutMs,
  );
}

export type EmailRecipient = { clientId: string; storedName: string; nameReader: unknown };

export async function recipientCommunicationName(studioId: string, recipient: EmailRecipient | undefined): Promise<string | null> {
  if (!recipient) return null;
  return loadCommunicationName(recipient.nameReader, studioId, recipient.clientId, recipient.storedName);
}
