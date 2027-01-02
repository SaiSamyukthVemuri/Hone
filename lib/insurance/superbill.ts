import type { ClaimLine } from "./claims";
import type { ClaimWithMoney } from "./claims-server";

export type SuperbillVisit = { id: string; on: string; lines: ClaimLine[]; detail: string; charge: number };
export type Superbill = {
  key: string; payer: string; currency: string; from: string; to: string; practice: string[]; client: string[]; practitioner: string[]; diagnoses: string[]; visits: SuperbillVisit[];
  total: { charge: number; client: number; insurer: number; writtenOff: number; open: number };
};
const some = (...xs: (string | null | undefined | false)[]) => xs.filter((x): x is string => typeof x === "string" && x !== "");

// Constraint: one sheet per practitioner and insurance, so every number on it belongs to the same people.
export function superbills(claims: readonly ClaimWithMoney[]): Superbill[] {
  const groups = new Map<string, ClaimWithMoney[]>();
  for (const c of [...claims].sort((a, b) => (a.service_on < b.service_on ? -1 : a.service_on > b.service_on ? 1 : a.number - b.number))) {
    if (c.snapshot.insurance.rank === "secondary" && claims.some((x) => x.appointment_id === c.appointment_id && x.snapshot.insurance.rank !== "secondary")) continue;
    const key = [c.practitioner_id, c.case_id, c.money_currency].join(":");
    groups.set(key, [...(groups.get(key) ?? []), c]);
  }
  return [...groups].map(([key, list]) => {
    const s = list.at(-1)!.snapshot, us = s.country === "US", p = s.practice, w = s.practitioner, i = s.insurance;
    const add = (pick: (c: ClaimWithMoney) => number) => list.reduce((n, c) => n + pick(c), 0);
    return {
      key, payer: s.payer.name, currency: list[0].money_currency, from: list[0].service_on, to: list.at(-1)!.service_on,
      practice: some(p.business_name, p.address, p.phone, p.email, p.npi && `NPI ${p.npi}`, p.tax_id && `${us ? "Tax ID" : "Business number"} ${p.tax_id}`),
      client: some(s.client.name, s.client.birth_date && `Born ${s.client.birth_date}`, s.client.address, s.payer.name, i.member_id && `Member ${i.member_id}`, i.group_number && `Group ${i.group_number}`, i.holder_name && `Policyholder ${i.holder_name}`, i.record_number && `Record ${i.record_number}`, s.approval?.number && `Approval ${s.approval.number}`),
      practitioner: some([w.name_on_claims ?? w.name, w.credentials].filter(Boolean).join(", "), w.npi && `NPI ${w.npi}`, w.licence && `${us ? "License" : "Registration"} ${[w.licence, w.licence_region].filter(Boolean).join(", ")}`, i.referred_by && `Referred by ${i.referred_by}`),
      diagnoses: [...new Set(list.flatMap((c) => c.snapshot.diagnoses.map((d) => some(d.code, d.text).join(" "))))],
      visits: list.map((c) => ({ id: c.id, on: c.service_on, lines: c.lines, detail: some(c.snapshot.chart?.minutes ? `${c.snapshot.chart.minutes} minutes` : null, c.snapshot.chart?.areas?.join(", ")).join(", "), charge: c.split.charge })),
      total: { charge: add((c) => c.split.charge), client: add((c) => c.split.client), insurer: add((c) => c.split.insurer), writtenOff: add((c) => c.split.writtenOff), open: add((c) => c.split.open) },
    };
  });
}
