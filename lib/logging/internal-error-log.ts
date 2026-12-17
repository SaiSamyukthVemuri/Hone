import { withoutRecordIds } from "@/lib/logging/safe-log";
import { redactCredentials } from "@/lib/logging/webhook-secret";

export function logInternalError(event: string, detail: unknown): void {
  try {
    console.error(redactCredentials(JSON.stringify({ event, detail, timestamp: new Date().toISOString() })));
  } catch {
    console.error(redactCredentials(event), ...withoutRecordIds([detail]));
  }
}
