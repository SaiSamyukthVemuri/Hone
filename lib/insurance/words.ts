export const INSURANCE_PATH = "/insurance";
export const INSURANCE_SETTINGS_PATH = "/settings/insurance";

export const CHECK_RESULT = { verified: "Verified", needs_review: "Needs review", inactive: "Inactive", unavailable: "Verification unavailable" } as const;
export type CheckResult = keyof typeof CHECK_RESULT;
export const TREATMENT_ANSWER = { covered: "Electrolysis is covered", not_covered: "Electrolysis isn't covered", not_stated: "Electrolysis wasn't confirmed" } as const;
export type TreatmentAnswer = keyof typeof TREATMENT_ANSWER;
export const UNIT = { visits: "visits", minutes: "minutes", units: "units" } as const;
export type Unit = keyof typeof UNIT;
export const DOCUMENT_KIND = { card: "Insurance card", approval: "Approval letter", referral: "Referral", clinical: "Clinical document", payment_statement: "Payment statement", other: "Other" } as const;
export type DocumentKind = keyof typeof DOCUMENT_KIND;
export const SUBMIT_BY = { office_ally: "Office Ally", insurer_site: "The insurer's own website", client: "The client submits it", other: "Another way" } as const;
export type SubmitBy = keyof typeof SUBMIT_BY;
export const sentThrough = (by: SubmitBy): string => (by === "office_ally" ? SUBMIT_BY[by] : SUBMIT_BY[by].toLowerCase());

export type Country = "US" | "CA";
export type TextField = { key: string; label: string; hint?: string; type?: "text" | "date" | "textarea"; wide?: boolean };

// Constraint: US billing numbers are never asked of a Canadian studio.
export function practiceFields(country: Country): TextField[] {
  const us = country === "US";
  return [
    { key: "business_name", label: "Legal business name" },
    { key: "address", label: "Billing address", wide: true },
    { key: "phone", label: "Billing phone" },
    { key: "contact", label: "Billing contact" },
    { key: "email", label: "Billing email" },
    ...(us
      ? [
          { key: "npi", label: "Practice NPI", hint: "10 digits" },
          { key: "tax_id", label: "Tax ID (EIN)" },
          { key: "taxonomy", label: "Taxonomy code" },
          { key: "place_of_service", label: "Place of service code" },
        ]
      : [{ key: "tax_id", label: "Business number", hint: "If your insurers ask for it" }]),
  ];
}
export function practitionerFields(country: Country): TextField[] {
  return [
    { key: "name_on_claims", label: "Name on claims" },
    { key: "credentials", label: "Credentials" },
    { key: "licence", label: country === "US" ? "License number" : "Registration number" },
    { key: "licence_region", label: country === "US" ? "License state" : "Province" },
    ...(country === "US" ? [{ key: "npi", label: "NPI", hint: "10 digits" }, { key: "taxonomy", label: "Taxonomy code" }] : []),
  ];
}
export const CASE_FIELDS: readonly TextField[] = [
  { key: "member_id", label: "Member number" },
  { key: "policy_number", label: "Policy number" },
  { key: "group_number", label: "Group number" },
  { key: "holder_name", label: "Policyholder", hint: "If it isn't the client" },
  { key: "holder_relationship", label: "Client's relationship to the policyholder" },
  { key: "holder_birth_date", label: "Policyholder's birth date", type: "date" },
  { key: "record_number", label: "Medical record number" },
  { key: "referred_by", label: "Referred by" },
  { key: "referred_on", label: "Referral date", type: "date" },
  { key: "notes", label: "Billing notes", hint: "Only your team sees this.", type: "textarea", wide: true },
];
