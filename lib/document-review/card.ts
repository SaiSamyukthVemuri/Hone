import { CLIENT_NAME_MAX } from "@/lib/clients/identity";
import { canonicalForHeader, parseDateLoose, type CanonicalField } from "@/lib/import/quick-import";
import type { Review } from "./types";

const labels: Partial<Record<CanonicalField, string>> = {
  client_name: "Client",
  first_name: "First name",
  last_name: "Last name",
  phone: "Phone",
  email: "Email",
  date_of_birth: "Date of birth",
  allergies: "Allergies",
  treatment_area: "Treatment area",
  last_visit_date: "Last visit",
  modality: "Modality",
  method_or_machine: "Method or machine",
  probe_type: "Probe type",
  probe_size: "Probe size",
  probe_lot: "Probe lot",
  tolerance: "Tolerance",
  reaction: "Reaction",
  caution_note: "Caution",
  next_visit_note: "Next visit",
  aftercare_marked: "Aftercare marked",
  imported_note: "Imported note",
  general_notes: "Notes",
};

function cardValue(key: CanonicalField, raw: string) {
  if (!raw || raw.length > 500 || /[\p{Cc}\p{Cf}�]/u.test(raw)) return null;
  if (key === "phone") {
    return /^\+?[\d ().-]+$/.test(raw) && /^\d{7,15}$/.test(raw.replace(/\D/g, "")) ? raw : null;
  }
  if (/^[=+@-]/.test(raw)) return null;
  switch (key) {
    case "client_name":
    case "first_name":
    case "last_name":
      return raw.length <= CLIENT_NAME_MAX && /^\p{L}[\p{L}\p{M} .’'-]*$/u.test(raw) ? raw : null;
    case "email":
      return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw) ? raw : null;
    case "date_of_birth":
    case "last_visit_date":
      return /(?:^\d{4}-|[./]\d{4}$)/.test(raw) ? parseDateLoose(raw) : null;
    case "aftercare_marked":
      return /^(yes|no)$/i.test(raw) ? raw.toLowerCase() : null;
    default:
      return /[\p{L}\p{N}]/u.test(raw) ? raw : null;
  }
}

function cardKey(label: string) {
  if (/^(?:patient(?: name)?|client name)$/i.test(label)) return "client_name";
  if (/^(?:last visit|last treatment|visit date)$/i.test(label)) return "last_visit_date";
  return canonicalForHeader(label);
}

export function readCard(text: string): Review {
  const result: Review = { fields: [], warnings: [] };
  const seen = new Set<CanonicalField>();
  let skipped = false;
  const rescan = { fields: [], warnings: ["Scan one client and one treatment at a time."] };
  if (text.length > 12_000 || text.includes("\f")) return rescan;

  for (const line of text.split(/\r\n?|\n/)) {
    const source = line.trim();
    if (!source) continue;
    const match = /^([^:：]{1,40})[:：](.*)$/u.exec(source);
    const key = match && cardKey(match[1].trim());
    const label = key && typeof key === "string" && Object.hasOwn(labels, key) && labels[key];
    if (!match || !key || !label) {
      skipped = true;
      continue;
    }
    // Constraint: Repeated fields may signal another client or visit even if one value is illegible.
    if (seen.has(key) || /[:：]/.test(match[2])) return rescan;
    seen.add(key);
    const value = cardValue(key, match[2].trim());
    if (value) result.fields.push({ key, label, value, source });
    else result.warnings.push(`Check the ${label.toLowerCase()} on the card.`);
  }

  if (seen.has("client_name") && (seen.has("first_name") || seen.has("last_name"))) return rescan;
  const birth = result.fields.find(f => f.key === "date_of_birth");
  const visit = result.fields.find(f => f.key === "last_visit_date");
  if (birth && visit && visit.value < birth.value) {
    result.fields = result.fields.filter(f => f !== birth && f !== visit);
    result.warnings.push("Check both dates. The visit appears to precede the birth date.");
  }
  if (skipped || !seen.size) result.warnings.push("Put one field on each line with a colon after its label.");
  return result;
}
