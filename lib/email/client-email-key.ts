export function clientEmailIdempotencyKey(studioId: string, templateKey: string, dedupeKey: string): string {
  return `hone-client-email-v1/${studioId}/${templateKey}/${dedupeKey}`;
}
