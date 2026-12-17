export type ClientIdentityFields = {
  name?: string | null;
  preferred_name?: string | null;
  legal_given_name?: string | null;
  legal_middle_name?: string | null;
  legal_family_name?: string | null;
  legal_name?: string | null;
};

function clean(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function clientLegalName(client: ClientIdentityFields): string | null {
  const parts = [client.legal_given_name, client.legal_middle_name, client.legal_family_name]
    .map(clean)
    .filter((part) => part.length > 0);
  if (parts.length > 0) return parts.join(" ");
  return clean(client.legal_name) || null;
}

export function clientDisplayName(client: ClientIdentityFields): string {
  return clean(client.preferred_name) || clean(client.name);
}

export function clientCommunicationName(client: ClientIdentityFields): string {
  return clientDisplayName(client);
}

export function clientClinicalName(client: ClientIdentityFields): string {
  return clientLegalName(client) ?? clean(client.name);
}

export function clientIdentityPair(client: ClientIdentityFields): { display: string; legal: string | null } {
  const display = clientDisplayName(client);
  const legal = clientLegalName(client);
  return { display, legal: legal !== null && legal !== display ? legal : null };
}

export const CLIENT_NAME_MAX = 200;
export const CLIENT_NAME_TOO_LONG = `Name must be ${CLIENT_NAME_MAX} characters or fewer.`;

export const PREFERRED_NAME_MAX = 200;

export type WithPreferredName = { preferred_name?: string | null };

export function parsePreferredName(
  raw: FormDataEntryValue | string | null | undefined,
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: true, value: null };
  const value = clean(raw);
  if (value.length === 0) return { ok: true, value: null };
  if (value.length > PREFERRED_NAME_MAX) {
    return { ok: false, error: `Preferred name must be ${PREFERRED_NAME_MAX} characters or fewer.` };
  }
  return { ok: true, value };
}

export type LegalIdentityInput = {
  legal_given_name: string | null;
  legal_middle_name: string | null;
  legal_family_name: string | null;
};

export function parseLegalIdentity(raw: {
  given?: FormDataEntryValue | string | null;
  middle?: FormDataEntryValue | string | null;
  family?: FormDataEntryValue | string | null;
}): { ok: true; value: LegalIdentityInput } | { ok: false; error: string } {
  const part = (v: FormDataEntryValue | string | null | undefined): string | null =>
    typeof v === "string" ? clean(v) || null : null;
  const value: LegalIdentityInput = {
    legal_given_name: part(raw.given),
    legal_middle_name: part(raw.middle),
    legal_family_name: part(raw.family),
  };
  for (const v of Object.values(value)) {
    if (v !== null && v.length > PREFERRED_NAME_MAX) {
      return { ok: false, error: `Each legal name part must be ${PREFERRED_NAME_MAX} characters or fewer.` };
    }
  }
  if (value.legal_given_name === null && value.legal_family_name === null) {
    return { ok: false, error: "Enter at least a given name or a family name." };
  }
  return { ok: true, value };
}

export function clinicalPacketName(client: ClientIdentityFields): string {
  const legal = clientClinicalName(client);
  const preferred = clean(client.preferred_name);
  return preferred && preferred.toLowerCase() !== legal.toLowerCase() ? `${legal} (${preferred})` : legal;
}

export function insurerDocumentName(client: ClientIdentityFields): string {
  return clientClinicalName(client);
}
