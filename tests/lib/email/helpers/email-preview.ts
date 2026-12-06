export const PREVIEW_CHARS = 140;

export const FORBIDDEN: RegExp[] = [
  /Zephyrine/,
  /Electrolysis|Upper Lip/i,
  /\b\d{1,2}:\d{2}\b/,
  /\b(AM|PM)\b/,
  /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i,
  /\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/i,
  /\b(today|tomorrow|tonight|missed|aftercare|treatment|cancel)/i,
  /\b2031\b/,
];

const decode = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&rsquo;/g, "’")
    .replace(/&middot;/g, "·")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");

function wholeWordWindow(text: string): string {
  let end = Math.min(PREVIEW_CHARS, text.length);
  while (end < text.length && !/\s/.test(text[end])) end += 1;
  return text.slice(0, end);
}

export function simulatedPreview(html: string): string {
  const body = html.slice(html.search(/<body\b[^>]*>/i));
  const text = decode(
    body
      .replace(/<(style|title|head)[\s\S]*?<\/\1>/gi, "")
      .replace(/<[^>]+>/g, " "),
  );
  return wholeWordWindow(
    text
      .replace(/[ ﻿͏]/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

export function plainTextPreview(text: string): string {
  return wholeWordWindow(text.replace(/\s+/g, " ").trim());
}

export function previewWindow(html: string): string {
  const body = html.slice(html.search(/<body\b[^>]*>/i));
  return decode(body.replace(/<[^>]+>/g, "")).slice(0, PREVIEW_CHARS);
}

export function previewLeaks(subject: string, preview: string): string[] {
  return FORBIDDEN.filter((re) => re.test(preview) && !re.test(subject)).map(String).sort();
}
