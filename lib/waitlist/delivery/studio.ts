export type DeliveryStudio = {
  id: string;
  name?: string | null;
  timezone?: string | null;
  postcare_contact_email?: string | null;
  owner_email?: string | null;
  address?: string | null;
  address_visibility?: unknown;
};

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function deliveryStudio(id: string, row: Record<string, unknown>): DeliveryStudio {
  return {
    id,
    name: text(row.name),
    timezone: text(row.timezone),
    postcare_contact_email: text(row.postcare_contact_email),
    owner_email: text(row.owner_email),
    address: text(row.address),
    address_visibility: row.address_visibility,
  };
}
