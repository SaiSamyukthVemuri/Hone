import { parsePreferredName } from "@/lib/clients/identity";

export const editableFields = {
  preferred_name: ["Preferred name", 200],
  pronouns: ["Pronouns", 100],
  address: ["Address", 1000],
  emergency_contact_name: ["Emergency contact name", 200],
  emergency_contact_phone: ["Emergency contact phone", 50],
} as const;

export type EditableField = keyof typeof editableFields;
export type ProfileEdits = Record<EditableField, string | null>;
export type Profile = ProfileEdits & {
  name: string;
  phone: string | null;
  email: string | null;
  date_of_birth: string | null;
};

export const editableKeys = Object.keys(editableFields) as EditableField[];

export function parseProfile(form: FormData): ProfileEdits | null {
  const values = {} as ProfileEdits;
  for (const key of editableKeys) {
    const value = form.get(key);
    if (typeof value !== "string" || form.getAll(key).length !== 1 ||
        value.length > editableFields[key][1] || /\p{Cc}/u.test(value.replace(/[\n\r]/g, ""))) return null;
    values[key] = value.trim() || null;
  }
  const preferred = parsePreferredName(values.preferred_name);
  if (!preferred.ok) return null;
  values.preferred_name = preferred.value;
  return values;
}
