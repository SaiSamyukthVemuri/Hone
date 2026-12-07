export type ClientSelfServiceForm = { cancellation: boolean; reschedule: boolean };

function strictBool(value: FormDataEntryValue | null): boolean | null {
  if (value === "true") return true;
  if (value === "false") return false;
  return null;
}

export function parseClientSelfServiceForm(formData: FormData): ClientSelfServiceForm | null {
  const cancellation = strictBool(formData.get("client_cancellation_enabled"));
  const reschedule = strictBool(formData.get("client_reschedule_enabled"));
  if (cancellation === null || reschedule === null) return null;
  return { cancellation, reschedule };
}
