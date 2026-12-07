import { isLoopbackUrl } from "../../../lib/net/loopback";
// Security: this does not prove the stack is the owned one; vitest's paired-target guard does.
export function apiUrlInForce(env: Record<string, string | undefined>, validatedDefault: string): string {
  return env.E2E_SUPABASE_URL || validatedDefault;
}
export function assertLoopbackPair(dbUrl: string, apiUrl: string): void {
  if (!dbUrl || !apiUrl || !isLoopbackUrl(dbUrl) || !isLoopbackUrl(apiUrl)) {
    throw new Error(
      "trigger-disabling probe refused: the DB and API URLs must both be loopback (the owned pair is enforced by vitest.db.config.ts)",
    );
  }
}
