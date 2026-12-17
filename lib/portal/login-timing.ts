const MIN_PORTAL_LOGIN_RESPONSE_MS = 900;

export async function waitUntilMinimumElapsed(startedAt: number): Promise<void> {
  const remaining = MIN_PORTAL_LOGIN_RESPONSE_MS - (Date.now() - startedAt);
  if (remaining > 0) await new Promise<void>((resolve) => setTimeout(resolve, remaining));
}
