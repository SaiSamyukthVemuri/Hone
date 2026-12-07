function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const PRIVACY_TAIL =
  " For your privacy, the details of this message are not shown in this preview. They appear only when you open the message.";

export function clientPreheader(studioName: string | null | undefined): string {
  const studio = studioName?.trim();
  return (studio
    ? `A message from ${studio}. Open it to see the details.`
    : "Open this message to see the details.") + PRIVACY_TAIL;
}

export function studioPreheader(studioName: string | null | undefined): string {
  const studio = studioName?.trim();
  return (studio
    ? `New activity at ${studio} in Hone. Open it to see the details.`
    : "New activity in Hone. Open it to see the details.") + PRIVACY_TAIL;
}

const FILLER = "&#8199;&#65279;&#847; ".repeat(90);

const HIDDEN =
  "display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;";

export function preheaderBlock(preheader: string): string {
  return (
    `<div data-hone-preheader style="${HIDDEN}">${escapeHtml(preheader)}</div>` +
    `<div style="${HIDDEN}">${FILLER}</div>`
  );
}

export function withPreheader(html: string, preheader: string): string {
  const block = preheaderBlock(preheader);
  const m = /<body\b[^>]*>/i.exec(html);
  if (!m) return block + html;
  const at = m.index + m[0].length;
  return html.slice(0, at) + block + html.slice(at);
}

export function withTextPreheader(text: string, preheader: string): string {
  return `${preheader}\n\n${text}`;
}
