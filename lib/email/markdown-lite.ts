export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeLinkHref(escapedUrl: string): string | null {
  const lower = escapedUrl.toLowerCase();
  if (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("mailto:")
  ) {
    return escapedUrl;
  }
  return null;
}

function renderInline(escaped: string): string {
  const linkPattern = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
  let withLinks = escaped.replace(linkPattern, (_match, label, url) => {
    const safeUrl = safeLinkHref(url);
    if (!safeUrl) {
      return `[${label}](${url})`;
    }
    return `<a href="${safeUrl}">${label}</a>`;
  });

  withLinks = withLinks.replace(
    /\*\*([^*\n]+)\*\*/g,
    (_m, body) => `<strong>${body}</strong>`,
  );
  withLinks = withLinks.replace(
    /(^|[^\*])\*([^*\n]+)\*(?!\*)/g,
    (_m, prefix, body) => `${prefix}<em>${body}</em>`,
  );
  return withLinks;
}

export function markdownLiteToHtml(text: string | null | undefined): string {
  if (!text || text.trim().length === 0) return "";
  const escaped = escapeHtml(text);
  const lines = escaped.replace(/\r\n?/g, "\n").split("\n");

  type Block =
    | { kind: "para"; lines: string[] }
    | { kind: "list"; items: string[] };
  const blocks: Block[] = [];

  function pushPara(line: string) {
    const last = blocks[blocks.length - 1];
    if (last && last.kind === "para") {
      last.lines.push(line);
    } else {
      blocks.push({ kind: "para", lines: [line] });
    }
  }
  function pushBullet(item: string) {
    const last = blocks[blocks.length - 1];
    if (last && last.kind === "list") {
      last.items.push(item);
    } else {
      blocks.push({ kind: "list", items: [item] });
    }
  }
  function paraBreak() {
    blocks.push({ kind: "para", lines: [] });
  }

  for (const raw of lines) {
    if (raw.trim().length === 0) {
      if (
        blocks.length > 0 &&
        blocks[blocks.length - 1].kind === "para" &&
        (blocks[blocks.length - 1] as { lines: string[] }).lines.length > 0
      ) {
        paraBreak();
      }
      continue;
    }
    const bulletMatch = raw.match(/^\s{0,3}-\s+(.*)$/);
    if (bulletMatch) {
      pushBullet(bulletMatch[1]);
    } else {
      pushPara(raw);
    }
  }

  const htmlParts: string[] = [];
  for (const block of blocks) {
    if (block.kind === "para") {
      if (block.lines.length === 0) continue;
      const inner = block.lines
        .map((l) => renderInline(l))
        .join("<br />");
      htmlParts.push(`<p>${inner}</p>`);
    } else {
      const items = block.items
        .map((i) => `<li>${renderInline(i)}</li>`)
        .join("");
      htmlParts.push(`<ul>${items}</ul>`);
    }
  }
  return htmlParts.join("\n");
}
