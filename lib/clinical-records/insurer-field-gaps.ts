export type InsurerFieldGapKey =
  | "legal_identity"
  | "medical_record_number"
  | "diagnosis"
  | "insurer_member_policy";

export type InsurerFieldGap = {
  key: InsurerFieldGapKey;
  label: string;
  reason: string;
};

export const NAME_ON_RECORD_LABEL = "Name on record";

export const INSURER_FIELD_GAPS: readonly InsurerFieldGap[] = [
  {
    key: "legal_identity",
    label: "Legal name",
    reason:
      "Not on the client profile row. Staff can record a legal name separately (HON-58, migration 0258; owner and practitioner only), and a legal name given on an intake form is kept with the intake; neither is included in this packet yet.",
  },
  {
    key: "medical_record_number",
    label: "Medical record number (MRN)",
    reason: "Not recorded in Hone.",
  },
  {
    key: "diagnosis",
    label: "Diagnosis or problem codes",
    reason: "Not recorded in Hone. Hone does not infer a diagnosis from treatment records.",
  },
  {
    key: "insurer_member_policy",
    label: "Insurer member or policy number",
    reason: "Not recorded in Hone. This is separate from a medical record number.",
  },
];

export type InsurerPacketIdentity = {
  nameLabel: typeof NAME_ON_RECORD_LABEL;
  name: string;
  gaps: readonly InsurerFieldGap[];
};

export function insurerPacketIdentity(client: { name: string }): InsurerPacketIdentity {
  return {
    nameLabel: NAME_ON_RECORD_LABEL,
    name: client.name,
    gaps: INSURER_FIELD_GAPS,
  };
}
