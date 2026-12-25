import type { FieldKey, Inline, RichBlock, RichText } from "./types";

export const FIELD_LABELS: Readonly<Record<FieldKey, string>> = {
  "client.firstName": "First name",
  "client.fullName": "Full name",
  "appointment.date": "Appointment date",
  "appointment.weekday": "Appointment day",
  "appointment.startTime": "Start time",
  "appointment.endTime": "End time",
  "appointment.duration": "Duration",
  "appointment.timeZone": "Time zone",
  "appointment.service": "Service",
  "appointment.practitioner": "Practitioner",
  "appointment.location": "Location",
  "studio.name": "Studio name",
  "studio.phone": "Studio phone",
  "studio.email": "Studio email",
  "studio.website": "Studio website",
  "studio.address": "Studio address",
  "policy.noticePeriod": "Notice period",
  "policy.deadline": "Change deadline",
  "policy.cancellationFee": "Late cancellation fee",
  "policy.noShowFee": "No-show fee",
  "refund.amount": "Refund amount",
  "refund.originalAmount": "Original payment",
};

// Constraint: the editor and the save check share these, so text the editor accepts is never refused on save.
export const MESSAGE_TEXT_MAX = 4000;
export const MESSAGE_BLOCKS_MAX = 50;

const KEY_BY_LABEL = new Map(Object.entries(FIELD_LABELS).map(([k, v]) => [v.toLowerCase(), k as FieldKey]));

export const fieldToken = (key: FieldKey) => `{${FIELD_LABELS[key]}}`;

export function inlinesToText(nodes: ReadonlyArray<Inline>): string {
  return nodes.map((n) => (n.type === "field" ? fieldToken(n.key) : n.text)).join("");
}

export function textToInlines(text: string, allowed: ReadonlySet<FieldKey>): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ type: "text", text: buf });
    buf = "";
  };
  for (const part of text.split(/(\{[^{}\n]{1,40}\})/)) {
    const key = /^\{.*\}$/.test(part) ? KEY_BY_LABEL.get(part.slice(1, -1).trim().toLowerCase()) : undefined;
    if (key && allowed.has(key)) {
      flush();
      out.push({ type: "field", key });
    } else {
      buf += part;
    }
  }
  flush();
  return out;
}

const LIST_ITEM = /^\s*[-*]\s+/;

export function richToText(blocks: RichText): string {
  return blocks
    .map((b) => {
      if (b.type === "paragraph" || b.type === "subheading") return inlinesToText(b.children);
      if (b.type === "list") return b.items.map((i) => `- ${inlinesToText(i)}`).join("\n");
      return "---";
    })
    .join("\n\n");
}

export function textToRich(text: string, allowed: ReadonlySet<FieldKey>): RichText {
  const blocks: RichBlock[] = [];
  for (const chunk of text.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const lines = chunk.split("\n").filter((l) => l.trim());
    if (lines.length === 0) continue;
    if (lines.length === 1 && /^\s*-{3,}\s*$/.test(lines[0])) {
      blocks.push({ type: "divider" });
    } else if (lines.every((l) => LIST_ITEM.test(l))) {
      blocks.push({ type: "list", ordered: false, items: lines.map((l) => textToInlines(l.replace(LIST_ITEM, "").trim(), allowed)) });
    } else {
      blocks.push({ type: "paragraph", children: textToInlines(lines.map((l) => l.trim()).join(" "), allowed) });
    }
  }
  return blocks;
}

export function messageProblem(blocks: RichText): string | null {
  if (blocks.length > MESSAGE_BLOCKS_MAX) return `This message has ${blocks.length} paragraphs. Shorten it to ${MESSAGE_BLOCKS_MAX} or fewer to save.`;
  const longest = Math.max(0, ...blocks.map((b) => (b.type === "list" ? b.items.length : 0)));
  if (longest > MESSAGE_BLOCKS_MAX) return `One list has ${longest} lines. Shorten it to ${MESSAGE_BLOCKS_MAX} or fewer to save.`;
  return null;
}
