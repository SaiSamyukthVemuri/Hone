import { parseDateLoose } from "@/lib/import/quick-import";
import type { Review } from "./types";

const identifiers = [
  [/^member (?:number|id|no\.?)$/i, "member_id", "Member number"],
  [/^policy (?:number|id|no\.?)$/i, "policy_number", "Policy number"],
  [/^group (?:number|id|no\.?)$/i, "group_number", "Group number"],
  [/^(?:prior )?(?:authori[sz]ation|approval|auth)(?: number| id| no\.?)$/i, "number", "Approval number"],
  [/^claim (?:number|id|no\.?)$/i, "claim_number", "Claim number"],
] as const;

// Constraint: Policy and authorization dates are separate fields, even on the same document.
const dates = [
  [/^(?:(?:approval|authorization) )?(?:starts(?: on)?|start date|valid from)$/i, "starts_on", "Authorization starts"],
  [/^(?:(?:approval|authorization) )?(?:ends(?: on)?|end date|valid (?:through|until))$/i, "ends_on", "Authorization ends"],
  [/^(?:policy|coverage) (?:starts|start date|effective date)$/i, "coverage_starts_on", "Coverage starts"],
  [/^(?:policy|coverage) (?:ends|end date|expiration date)$/i, "coverage_ends_on", "Coverage ends"],
] as const;

const titles = new Map([
  ["insurance card", "Insurance card"],
  ["approval letter", "Approval letter"],
  ["prior authorization", "Prior authorization"],
  ["authorization request", "Authorization request"],
  ["denial letter", "Denial letter"],
  ["denial notice", "Denial notice"],
  ["notice of denial", "Denial notice"],
  ["claim denial", "Claim denial"],
  ["claim rejection", "Claim rejection"],
  ["appeal request", "Appeal request"],
  ["referral", "Referral"],
  ["explanation of benefits", "Explanation of benefits"],
  ["payment statement", "Payment statement"],
  ["request for information", "Request for information"],
]);

export function readInsurance(text: string): Review {
  const review: Review = { fields: [], warnings: [] };
  const rescan = { fields: [], warnings: ["Review one member and one document at a time."] };
  if (text.length > 24_000 || text.includes("\f")) return rescan;
  const seen = new Set<string>();
  let repeated = false;
  let disputed = false;
  function add(key: string, label: string, value: string | null, source: string) {
    if (seen.has(key)) repeated = true;
    seen.add(key);
    if (value) review.fields.push({ key, label, value, source });
    else review.warnings.push(`Check the field labelled “${label}”.`);
  }

  for (const line of text.split(/\r\n?|\n/)) {
    const source = line.trim();
    if (!source) continue;
    if (/\b(?:denied|declined|rejected|not (?:approved|authorized)|revoked|pending)\b/i.test(source)) disputed = true;
    const title = titles.get(source.toLowerCase().replace(/^(?:subject|document type):\s*/, ""));
    if (title) {
      add("document_kind", "Document heading", title, source);
      continue;
    }
    const parts = /^([^:：#]{1,45})(#[:：]?|[:：])(.*)$/u.exec(source);
    if (!parts) continue;
    const label = parts[1].trim().replace(/\s+/g, " ") + (parts[2].startsWith("#") ? " number" : "");
    const raw = parts[3].trim();
    if (/^(?:member|patient|client)(?: name)?$/i.test(label)) {
      if (seen.has("member_name")) return rescan;
      seen.add("member_name");
      continue;
    }
    if (/^(?:payer|insurer|insurance company)$/i.test(label)) {
      add("payer_name", "Insurer", /^\p{L}[\p{L}\p{M}\d .&’'-]{1,99}$/u.test(raw) ? raw : null, source);
      continue;
    }
    const id = identifiers.find(([pattern]) => pattern.test(label));
    if (id) {
      if (/[:：#]/.test(raw)) return rescan;
      const valid = /^(?=.{2,80}$)(?=.*\d)[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(raw);
      add(id[1], id[2], valid ? raw : null, source);
      continue;
    }
    const date = dates.find(([pattern]) => pattern.test(label));
    if (date) {
      if (/[:：#]/.test(raw)) return rescan;
      const valid = /(?:^\d{4}-|[./]\d{4}$)/.test(raw) ? parseDateLoose(raw) : null;
      add(date[1], date[2], valid, source);
      continue;
    }
    if (/^(?:coverage limit|visit limit|limit)$/i.test(label)) {
      const valid = /^([1-9]\d{0,5})\s+(?:visits|minutes|units)$/i.exec(raw);
      add("limits", "Limit", valid && Number(valid[1]) <= 100_000 ? raw : null, source);
      continue;
    }
    const limit = /^(?:approved|authorized) (visits|minutes|units)$/i.exec(label);
    if (limit || /^approved$/i.test(label)) {
      const quantity = limit ? raw : raw.split(/\s+/)[0];
      const unit = limit?.[1] ?? /^\d+\s+(visits|minutes|units)$/i.exec(raw)?.[1];
      const valid = unit && /^[1-9]\d{0,5}$/.test(quantity) && Number(quantity) <= 100_000;
      add("approved", "Approved quantity", valid ? quantity : null, source);
      if (unit && valid) add("unit", "Counted in", unit.toLowerCase(), source);
    }
  }

  if (repeated) return rescan;
  const heading = review.fields.find(f => f.key === "document_kind")?.value;
  const hasApproval = review.fields.some(f => f.key === "number") || heading === "Approval letter" || heading === "Prior authorization";
  if (!hasApproval) {
    const before = review.fields.length;
    review.fields = review.fields.filter(f =>
      (f.key !== "starts_on" && f.key !== "ends_on") || /^(approval|authorization)\s/i.test(f.source),
    );
    if (review.fields.length < before) review.warnings.push("Check whether the dates refer to the policy or an authorization.");
  }
  if (seen.has("approved") && (disputed || (heading && !["Prior authorization", "Approval letter"].includes(heading)))) {
    review.fields = review.fields.filter(f => f.key !== "approved" && f.key !== "unit");
    review.warnings.push("Check the approval quantity on the original authorization.");
  }
  for (const prefix of ["", "coverage_"]) {
    const start = review.fields.find(field => field.key === prefix + "starts_on");
    const end = review.fields.find(field => field.key === prefix + "ends_on");
    if (start && end && end.value < start.value) {
      review.fields = review.fields.filter(f => f !== start && f !== end);
      review.warnings.push("Check the date range. The end precedes the start.");
    }
  }
  if (!review.fields.length && !review.warnings.length) review.warnings.push("No labelled insurance fields found.");
  review.warnings.push("Check these details with the insurer. A scan cannot confirm coverage.");
  return review;
}
