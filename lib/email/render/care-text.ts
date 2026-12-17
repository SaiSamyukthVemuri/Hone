import type { Inline } from "./types";

export type CareBlock = { kind: "para"; lines: Inline[][] } | { kind: "list"; items: Inline[][] };

// Constraint: reads the same markdown-lite the live aftercare email reads (paragraphs, "- " bullets, **bold**,
// *italic*, [label](link)). Security: only https and mailto links stay links; anything else stays plain text.
const TOKEN = /\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;

function line(raw: string): Inline[] {
  const out: Inline[] = [];
  let at = 0;
  for (const m of raw.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    if (start > at) out.push({ type: "text", text: raw.slice(at, start) });
    if (m[1] !== undefined) {
      out.push(/^(https:\/\/|mailto:)/i.test(m[2]) ? { type: "link", href: m[2], text: m[1] } : { type: "text", text: m[1] });
    } else if (m[3] !== undefined) out.push({ type: "text", text: m[3], bold: true });
    else out.push({ type: "text", text: m[4], italic: true });
    at = start + m[0].length;
  }
  if (at < raw.length) out.push({ type: "text", text: raw.slice(at) });
  return out;
}

export function parseCareText(text: string | null | undefined): CareBlock[] {
  if (!text?.trim()) return [];
  const blocks: CareBlock[] = [];
  let gap = true;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (!raw.trim()) {
      gap = true;
      continue;
    }
    const last = blocks[blocks.length - 1];
    const bullet = raw.match(/^\s{0,3}-\s+(.*)$/);
    if (bullet) {
      if (last?.kind === "list") last.items.push(line(bullet[1]));
      else blocks.push({ kind: "list", items: [line(bullet[1])] });
    } else if (last?.kind === "para" && !gap) last.lines.push(line(raw));
    else blocks.push({ kind: "para", lines: [line(raw)] });
    gap = false;
  }
  return blocks;
}
