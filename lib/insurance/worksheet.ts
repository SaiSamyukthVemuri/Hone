import type { Claim } from "./claims";
import { minorText } from "./input";

// Constraint: this is a list to type from. It isn't a claim file, and no service has confirmed it can import it.
export const WORKSHEET_HEADERS = [
  "Claim", "Service date", "Start", "End", "Charted minutes", "Client", "Birth date", "Client address", "Client phone", "Insurer", "Payer ID", "Member number", "Policy number", "Group number", "Policyholder", "Relationship to policyholder", "Policyholder birth date", "Coverage",
  "Approval number", "Diagnosis codes", "Line", "Procedure code", "Description", "Units", "Claim charge", "Currency", "Practitioner", "Practitioner NPI", "License or registration", "Referred by", "Business", "Business address", "Business NPI", "Tax ID", "Place of service", "Status", "Sent on", "Confirmation number",
] as const;
type Row = Partial<Record<(typeof WORKSHEET_HEADERS)[number], string>>;

export function worksheetRows<T extends Claim>(claims: readonly T[], word: (c: T) => string): Row[] {
  return claims.flatMap((c) => {
    const s = c.snapshot, i = s.insurance;
    const base: Row = {
      Claim: `${c.number}${c.version > 1 ? `-${c.version}` : ""}`, "Service date": c.service_on, Start: s.visit.starts, End: s.visit.ends, "Charted minutes": s.chart?.minutes ? String(s.chart.minutes) : "", Client: s.client.name, "Birth date": s.client.birth_date ?? "",
      "Client address": s.client.address ?? "", "Client phone": s.client.phone ?? "", Insurer: s.payer.name, "Payer ID": s.payer.payer_code ?? "", "Member number": i.member_id ?? "", "Policy number": i.policy_number ?? "", "Group number": i.group_number ?? "", Policyholder: i.holder_name ?? "",
      "Relationship to policyholder": i.holder_relationship ?? "", "Policyholder birth date": i.holder_birth_date ?? "", Coverage: i.rank === "secondary" ? "Second" : "First", "Approval number": s.approval?.number ?? "", "Diagnosis codes": s.diagnoses.map((d) => d.code).filter(Boolean).join("; "),
      Practitioner: s.practitioner.name_on_claims ?? s.practitioner.name ?? "", "Practitioner NPI": s.practitioner.npi ?? "", "License or registration": s.practitioner.licence ?? "", "Referred by": i.referred_by ?? "", Business: s.practice.business_name ?? "", "Business address": s.practice.address ?? "",
      "Business NPI": s.practice.npi ?? "", "Tax ID": s.practice.tax_id ?? "", "Place of service": s.practice.place_of_service ?? "", Status: word(c), "Sent on": c.submitted_on ?? "", "Confirmation number": c.reference ?? "",
    };
    // Constraint: the charge sits on the first line only, so adding up the column never counts a claim twice.
    return (c.lines.length > 0 ? c.lines : [{}]).map((l, n) => ({ ...base, Line: String(n + 1), "Procedure code": l.code ?? "", Description: l.text ?? "", Units: l.units ?? "", "Claim charge": n === 0 ? minorText(c.charge_minor) : "", Currency: c.money_currency.toUpperCase() }));
  });
}
