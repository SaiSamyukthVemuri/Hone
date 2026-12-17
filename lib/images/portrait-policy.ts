import "server-only";

export function clientPortraitEnabled(): boolean {
  return process.env.HONE_CLIENT_PORTRAIT_ENABLED === "true";
}
