// Drop the whole field. Decode only for detection, never for display.
export function containsWebhookSecret(text: string): boolean {
  let probe = text;
  for (let depth = 0; depth <= 4; depth++) {
    if (/vercel[-_ ]?(?:protection[-_ ]?|automation[-_ ]?)?bypass|webhooks?[^?\s"']*\?/i.test(probe)) return true;
    if (!/%[a-f\d]{2}|\\u00[a-f\d]{2}/i.test(probe)) return false;
    probe = probe.replace(/(?:%|\\u00)([a-f\d]{2})/gi, (_, hex) =>
      String.fromCharCode(parseInt(hex, 16)),
    );
  }
  return true;
}
